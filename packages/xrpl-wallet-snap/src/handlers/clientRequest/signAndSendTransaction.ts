import { TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  resolveUnifiedSwapTransactionType,
} from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';
import type { CaipAssetType } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';
import type { Payment } from 'xrpl';

import type {
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip2ChainId,
} from '../../api';
import type { XrplKeyringAccount } from '../../services/account';
import type {
  AssetMetadataService,
  XrplAssetMetadata,
} from '../../services/asset-metadata';
import { XrplTransactionType } from '../../services/network';
import { KeyringTransactionType } from '../../services/transaction/KeyringTransactionBuilder';
import { getIouPaymentDebit } from '../../services/transaction/simulation/utils';
import type { Transaction } from '../../services/transaction/Transaction';
import type { TransactionService } from '../../services/transaction/TransactionService';
import {
  isIouPaymentAmt,
  normalizeTransactions,
} from '../../services/transaction/utils';
import { getSlip44AssetId, toCaip19IouAssetId, trackError } from '../../utils';
import { toDisplayBalance } from '../../utils/currency';
import type {
  AccountResolver,
  ResolvedActivatedAccount,
} from '../accountResolver';
import { TrackTransactionHandler } from '../cronjob/trackTransaction';
import type {
  SignAndSendTransactionJsonRpcRequest,
  SignAndSendTransactionJsonRpcResponse,
} from './api';
import {
  SignAndSendTransactionJsonRpcRequestStruct,
  SignAndSendTransactionJsonRpcResponseStruct,
} from './api';
import { BaseClientRequestHandler } from './base/base';

type SwapAssetIds = {
  sourceAssetId: KnownCaip19AssetIdOrSlip44Id;
  destAssetId: CaipAssetType;
};

export class SignAndSendTransactionHandler extends BaseClientRequestHandler<
  SignAndSendTransactionJsonRpcRequest,
  SignAndSendTransactionJsonRpcResponse
> {
  readonly #transactionService: TransactionService;

  readonly #assetMetadataService: AssetMetadataService;

  readonly #analyticsService: AnalyticsService;

  constructor({
    logger,
    accountResolver,
    transactionService,
    assetMetadataService,
    analyticsService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    transactionService: TransactionService;
    assetMetadataService: AssetMetadataService;
    analyticsService: AnalyticsService;
  }) {
    const prefixedLogger = logger.withPrefix(
      '[👋 SignAndSendTransactionHandler]',
    );
    super({
      accountResolver,
      logger: prefixedLogger,
      requestStruct: SignAndSendTransactionJsonRpcRequestStruct,
      responseStruct: SignAndSendTransactionJsonRpcResponseStruct,
    });
    this.#transactionService = transactionService;
    this.#assetMetadataService = assetMetadataService;
    this.#analyticsService = analyticsService;
  }

  /**
   * Signs and submits the envelope built by MetaMask CrossChain API and quoted by {@link ComputeFeeHandler}.
   *
   * Pass the same `trade.txHex` and scope used for `computeFee`.
   * This method does NOT request user confirmation. The trusted client must
   * verify the quote, display its details, and obtain explicit user approval.
   *
   * @param resolved - The resolved and activated account and wallet ({@link ResolvedActivatedAccount}).
   * @param request - The JSON-RPC request containing transaction details.
   * @param request.params.transaction - Encoded unsigned transaction.
   * @param request.params.scope - The CAIP-2 chain ID.
   * @returns A promise that resolves to the JSON-RPC response ({@link SignAndSendTransactionJsonRpcResponse}).
   */
  protected async execute(
    resolved: ResolvedActivatedAccount,
    request: SignAndSendTransactionJsonRpcRequest,
  ): Promise<SignAndSendTransactionJsonRpcResponse> {
    const { wallet, onChainAccount, account } = resolved;
    const { transaction: encodedTransaction, scope, options } = request.params;
    const { sourceAssetId, destAssetId } = options;
    const swapAssetIds = { sourceAssetId, destAssetId };
    const transactionType = resolveUnifiedSwapTransactionType(swapAssetIds);
    if (transactionType === undefined) {
      throw new Error('Unable to resolve the swap or bridge transaction type');
    }

    const { transaction, issuerTransferRates } =
      await this.#transactionService.createValidatedSwapTransaction({
        transaction: encodedTransaction,
        scope,
        onChainAccount,
      });

    const { signedTransaction } = wallet.signTransaction(transaction.getRaw());

    const transactionHash = await this.#transactionService.sendTransaction({
      scope,
      signedTransaction,
    });

    try {
      await this.#analyticsService.trackTransactionSubmitted({
        origin: DEFAULT_METAMASK_ORIGIN,
        accountType: account.type,
        chainIdCaip: scope,
        transactionType,
      });
    } catch (error) {
      this.logger.warn('Failed to record XRPL transaction submission', {
        error,
      });
    }

    await this.#savePendingTransaction({
      transactionId: transactionHash,
      account,
      scope,
      transaction,
      issuerTransferRates,
      swapAssetIds,
      transactionType,
    });

    // Submission already succeeded; a scheduling failure must not trigger a resend.
    try {
      await TrackTransactionHandler.scheduleBackgroundEvent({
        scope,
        txId: transactionHash,
        accountIdsOrAddresses: [account.id],
        transactionType,
      });
    } catch (error) {
      this.logger.warn('Failed to schedule XRPL transaction tracking', {
        error,
      });
    }

    return {
      transactionId: transactionHash,
    };
  }

  async #savePendingTransaction(params: {
    transactionId: string;
    scope: KnownCaip2ChainId;
    account: XrplKeyringAccount;
    transaction: Transaction;
    issuerTransferRates: ReadonlyMap<string, number>;
    swapAssetIds: SwapAssetIds;
    transactionType: TransactionType;
  }): Promise<void> {
    try {
      const {
        transactionId,
        scope,
        account,
        transaction,
        issuerTransferRates,
        swapAssetIds,
        transactionType,
      } = params;
      if (transactionType === TransactionType.BridgeSend) {
        await this.#transactionService.savePendingKeyringTransaction({
          type: KeyringTransactionType.BridgeSend,
          request: {
            fees: this.#transactionService.keyringTransactionBuilder.getBaseFees(
              transaction.fee,
              scope,
            ),
            txId: transactionId,
            account,
            scope,
            transactionType: TransactionType.BridgeSend,
            // For cross-chain swaps, we don't have any from and to assets,
            // the client will map the assets based on the transaction Id.
            from: [],
            to: [],
          },
        });
      } else {
        const { sendAmount, destAmount } = this.#resolveSameChainSwapAmounts(
          transaction,
          swapAssetIds,
          issuerTransferRates,
        );

        const { sourceAssetMetadata, destAssetMetadata } =
          await this.#resolveSameChainSwapAssetIds(
            swapAssetIds.sourceAssetId,
            swapAssetIds.destAssetId as KnownCaip19AssetIdOrSlip44Id,
          );

        await this.#transactionService.savePendingKeyringTransaction({
          type: KeyringTransactionType.Swap,
          request: {
            fees: this.#transactionService.keyringTransactionBuilder.getBaseFees(
              transaction.fee,
              scope,
            ),
            txId: transactionId,
            account,
            scope,
            toAddress: account.address,
            fromAsset: {
              unit: sourceAssetMetadata.units[0].symbol,
              type: sourceAssetMetadata.assetId,
              amount: sendAmount,
              fungible: true,
            },
            toAsset: {
              unit: destAssetMetadata.units[0].symbol,
              type: destAssetMetadata.assetId,
              amount: destAmount,
              fungible: true,
            },
          },
        });
      }
    } catch (error) {
      await trackError(error);
      this.logger.warn('Failed to map a transaction for swap and bridge send', {
        error,
      });
    }
  }

  #resolveSameChainSwapAmounts(
    transaction: Transaction,
    { sourceAssetId, destAssetId }: SwapAssetIds,
    issuerTransferRates: ReadonlyMap<string, number>,
  ): { sendAmount: string; destAmount: string } {
    const identifyAsset = (
      amount: Payment['Amount'],
    ): CaipAssetType | undefined => {
      if (typeof amount === 'string') {
        return getSlip44AssetId(transaction.scope);
      }
      return isIouPaymentAmt(amount)
        ? toCaip19IouAssetId(transaction.scope, amount.currency, amount.issuer)
        : undefined;
    };
    const legs = normalizeTransactions(transaction);
    const amountValue = (amount: Payment['Amount']): BigNumber =>
      new BigNumber(typeof amount === 'string' ? amount : amount.value);
    for (const leg of legs) {
      const raw = leg.getRaw();
      if (
        raw.TransactionType === XrplTransactionType.Payment &&
        raw.Account === raw.Destination &&
        raw.SendMax !== undefined &&
        sourceAssetId !== destAssetId &&
        identifyAsset(raw.SendMax) === sourceAssetId &&
        identifyAsset(raw.Amount) === destAssetId
      ) {
        const delivery = raw.DeliverMin ?? raw.Amount;
        let spend = amountValue(raw.SendMax);
        let receive = amountValue(delivery);
        // The Bridge API appends swap fees as direct payments to its fee wallet.
        // Account for those outflows without mixing in the separate network fee.
        for (const feeLeg of legs) {
          const fee = feeLeg.getRaw();
          if (
            fee.TransactionType !== XrplTransactionType.Payment ||
            fee.Account !== raw.Account ||
            fee.Destination === raw.Account ||
            fee.SendMax !== undefined ||
            fee.Paths !== undefined
          ) {
            continue;
          }
          const assetId = identifyAsset(fee.Amount);
          if (assetId !== sourceAssetId && assetId !== destAssetId) {
            continue;
          }
          const amount = amountValue(fee.Amount);
          const debit = isIouPaymentAmt(fee.Amount)
            ? getIouPaymentDebit({
                amount,
                senderId: fee.Account,
                destination: fee.Destination,
                issuer: fee.Amount.issuer,
                transferRate: issuerTransferRates.get(fee.Amount.issuer) ?? 0,
              })
            : amount;
          if (assetId === sourceAssetId) {
            spend = spend.plus(debit);
          } else {
            receive = receive.minus(debit);
          }
        }
        // These are quote bounds, not final ledger amounts. Match the API's
        // zero floor when a destination fee exceeds the gross delivery floor.
        receive = BigNumber.max(0, receive);
        return {
          sendAmount:
            typeof raw.SendMax === 'string'
              ? toDisplayBalance(spend)
              : spend.toFixed(),
          destAmount:
            typeof delivery === 'string'
              ? toDisplayBalance(receive)
              : receive.toFixed(),
        };
      }
    }
    return { sendAmount: '0', destAmount: '0' };
  }

  async #resolveSameChainSwapAssetIds(
    sourceAssetId: KnownCaip19AssetIdOrSlip44Id,
    destAssetId: KnownCaip19AssetIdOrSlip44Id,
  ): Promise<{
    sourceAssetMetadata: XrplAssetMetadata;
    destAssetMetadata: XrplAssetMetadata;
  }> {
    const [sourceAssetMetadata, destAssetMetadata] = await Promise.all([
      this.#resolveAsset(sourceAssetId),
      this.#resolveAsset(destAssetId),
    ]);
    return {
      sourceAssetMetadata,
      destAssetMetadata,
    };
  }

  /**
   * Resolves native metadata locally; IOU/MPT go through the token catalog /
   * ledger path. Missing catalog rows are not synthesized.
   *
   * @param assetId - CAIP-19 or slip44 asset id.
   * @returns Asset metadata for analytics / pending rows.
   */
  async #resolveAsset(
    assetId: KnownCaip19AssetIdOrSlip44Id,
  ): Promise<XrplAssetMetadata> {
    return this.#assetMetadataService.resolve(assetId);
  }
}
