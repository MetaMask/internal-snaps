import { TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  resolveUnifiedSwapTransactionType,
} from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';
import type { CaipAssetType } from '@metamask/utils';

import type {
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip2ChainId,
} from '../../api';
import type { XrplKeyringAccount } from '../../services/account';
import type {
  AssetMetadataService,
  XrplAssetMetadata,
} from '../../services/asset-metadata';
import { KeyringTransactionType } from '../../services/transaction/KeyringTransactionBuilder';
import type { Transaction } from '../../services/transaction/Transaction';
import type { TransactionService } from '../../services/transaction/TransactionService';
import { trackError } from '../../utils';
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
   * TODO: XRPL swaps are not supported yet; {@link TransactionService.createValidatedSwapTransaction}
   * always rejects. Kept so the RPC method remains available on this snap.
   *
   * CRITICAL SECURITY REQUIREMENT:
   * This method does NOT request user confirmation. The caller is responsible
   * for obtaining explicit user consent before invoking this method.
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

    const { sourceAssetId, destAssetId } = options;
    const swapAssetIds = { sourceAssetId, destAssetId };
    const transactionType = resolveUnifiedSwapTransactionType(swapAssetIds);

    if (transactionType === undefined) {
      throw new Error('Unable to resolve the swap or bridge transaction type');
    }

    await this.#analyticsService.trackTransactionSubmitted({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType,
    });

    await this.#savePendingTransaction({
      transactionId: transactionHash,
      account,
      scope,
      transaction,
      swapAssetIds,
      transactionType,
    });

    // Schedule the track-transaction background event.
    await TrackTransactionHandler.scheduleBackgroundEvent({
      scope,
      txId: transactionHash,
      // Same-chain swaps reuse the sender address as the receiver; cross-chain swaps
      // use a non-Xrpl receiver, so only the sender account id is tracked.
      accountIdsOrAddresses: [account.id],
      transactionType,
    });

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
        // If it is a native swap, we can extract the send and dest amounts from the transaction.
        // For contract swaps, we will fallback to have sendAmount and destAmount to 0.
        const { sendAmount, destAmount } =
          this.#resolveSameChainSwapAmounts(transaction);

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

  #resolveSameChainSwapAmounts(_transaction: Transaction): {
    sendAmount: string;
    destAmount: string;
  } {
    // for any case we can detect if it is a swap transaction, we force the swap value to 0
    // E.g: Swap with contract, Swap with payment.
    const sendAmount = '0';
    const destAmount = '0';

    // TODO: Implement the actual resolution of the swap amounts.

    return {
      sendAmount,
      destAmount,
    };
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
