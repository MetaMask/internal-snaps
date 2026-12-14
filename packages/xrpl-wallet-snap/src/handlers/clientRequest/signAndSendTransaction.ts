import { TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  resolveUnifiedSwapTransactionType,
} from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';
import type { CaipAssetType } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';
import { parseTransactionFlags } from 'xrpl';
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

    const transaction =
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
      swapAssetIds,
      transactionType,
    });

    // Submission already succeeded; a scheduling failure must not trigger a resend.
    const lastLedgerSequence = transaction.getRaw().LastLedgerSequence;
    try {
      await TrackTransactionHandler.scheduleBackgroundEvent({
        scope,
        txId: transactionHash,
        accountIdsOrAddresses: [account.id],
        transactionType,
        ...(typeof lastLedgerSequence === 'number'
          ? { lastLedgerSequence }
          : {}),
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
    swapAssetIds: SwapAssetIds;
    transactionType: TransactionType;
  }): Promise<void> {
    try {
      const {
        transactionId,
        scope,
        account,
        transaction,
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
  ): { sendAmount: string; destAmount: string } {
    const { scope } = transaction;
    const payments = normalizeTransactions(transaction)
      .map((leg) => leg.getRaw())
      .filter((leg) => leg.TransactionType === XrplTransactionType.Payment);
    const swap = payments.find(
      (payment) =>
        payment.Account === payment.Destination &&
        payment.SendMax !== undefined &&
        sourceAssetId !== destAssetId &&
        this.#identifyPaymentAsset(scope, payment.SendMax) === sourceAssetId &&
        this.#identifyPaymentAsset(scope, payment.Amount) === destAssetId,
    );
    if (swap?.SendMax === undefined) {
      return { sendAmount: '0', destAmount: '0' };
    }

    const delivery = swap.DeliverMin ?? swap.Amount;
    const spend = this.#amountValue(swap.SendMax).plus(
      this.#sumFeeDebits(payments, swap.Account, scope, sourceAssetId),
    );
    const receive = this.#amountValue(delivery).minus(
      this.#sumFeeDebits(payments, swap.Account, scope, destAssetId),
    );
    // Match the API's zero floor when the fee exceeds the gross delivery floor.
    const netReceive = BigNumber.max(0, receive);
    return {
      sendAmount:
        typeof swap.SendMax === 'string'
          ? toDisplayBalance(spend)
          : spend.toFixed(),
      destAmount:
        typeof delivery === 'string'
          ? toDisplayBalance(netReceive)
          : netReceive.toFixed(),
    };
  }

  #sumFeeDebits(
    payments: Payment[],
    account: string,
    scope: KnownCaip2ChainId,
    assetId: CaipAssetType,
  ): BigNumber {
    // The Bridge API appends swap fees as direct payments to its fee wallet.
    let total = new BigNumber(0);
    for (const fee of payments) {
      if (
        fee.Account !== account ||
        fee.Destination === account ||
        fee.Paths !== undefined ||
        Object.hasOwn(parseTransactionFlags(fee), 'tfPartialPayment') ||
        this.#identifyPaymentAsset(scope, fee.Amount) !== assetId ||
        this.#identifyPaymentAsset(scope, fee.SendMax ?? fee.Amount) !== assetId
      ) {
        continue;
      }
      total = total.plus(this.#amountValue(fee.SendMax ?? fee.Amount));
    }
    return total;
  }

  #identifyPaymentAsset(
    scope: KnownCaip2ChainId,
    amount: Payment['Amount'],
  ): CaipAssetType | undefined {
    if (typeof amount === 'string') {
      return getSlip44AssetId(scope);
    }
    return isIouPaymentAmt(amount)
      ? toCaip19IouAssetId(scope, amount.currency, amount.issuer)
      : undefined;
  }

  #amountValue(amount: Payment['Amount']): BigNumber {
    return new BigNumber(typeof amount === 'string' ? amount : amount.value);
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
