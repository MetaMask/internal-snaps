import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';

import type { AssetMetadataService } from '../../services/asset-metadata';
import type { AccountNotActivatedException } from '../../services/network/exceptions';
import type { TransactionService } from '../../services/transaction';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
} from '../../services/transaction/exceptions';
import { isSlip44Id, toDisplayBalance, formatIouAmount } from '../../utils';
import type {
  AccountResolver,
  ResolvedActivatedAccount,
} from '../accountResolver';
import { RESOLVE_ACCOUNT_FULL_FROM_KEYRING_STATE } from '../accountResolver';
import type {
  GetMaxSendableAmountJsonRpcRequest,
  GetMaxSendableAmountJsonRpcResponse,
} from './api';
import {
  GetMaxSendableAmountJsonRpcRequestStruct,
  GetMaxSendableAmountJsonRpcResponseStruct,
} from './api';
import { BaseClientRequestHandler } from './base/base';

const ZERO_AMOUNT: GetMaxSendableAmountJsonRpcResponse = { amount: '0' };

type MaxSendableAssetId =
  GetMaxSendableAmountJsonRpcRequest['params']['assetId'];

export class GetMaxSendableAmountHandler extends BaseClientRequestHandler<
  GetMaxSendableAmountJsonRpcRequest,
  GetMaxSendableAmountJsonRpcResponse
> {
  readonly #assetMetadataService: AssetMetadataService;

  readonly #transactionService: TransactionService;

  constructor({
    logger,
    accountResolver,
    assetMetadataService,
    transactionService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    assetMetadataService: AssetMetadataService;
    transactionService: TransactionService;
  }) {
    const prefixedLogger = logger.withPrefix(
      '[💰 GetMaxSendableAmountHandler]',
    );
    super({
      accountResolver,
      logger: prefixedLogger,
      requestStruct: GetMaxSendableAmountJsonRpcRequestStruct,
      responseStruct: GetMaxSendableAmountJsonRpcResponseStruct,
      resolveAccountOptions: RESOLVE_ACCOUNT_FULL_FROM_KEYRING_STATE,
    });
    this.#assetMetadataService = assetMetadataService;
    this.#transactionService = transactionService;
  }

  /**
   * Computes the maximum amount that would pass {@link ClientRequestMethod.OnAmountInput}.
   *
   * When the fee is the only reason the full balance cannot pass, the full
   * balance of the asset being sent is returned instead of `0`, so the client
   * can still offer it as the max and let `onAmountInput` explain the
   * shortfall. This is the shared contract of the non-EVM
   * `getMaxSendableAmount` handlers, see the Tron
   * `ClientRequestHandler#handleGetMaxSendableAmount`.
   *
   * @param resolved - Keyring account, persisted on-chain snapshot, and wallet.
   * @param request - JSON-RPC request with `accountId` and `assetId` (optional
   * `toAddress` is accepted; `scope` is derived from `assetId`).
   * @returns The maximum sendable amount, or `0` when there is no balance to
   * send or the asset is not held.
   */
  protected async execute(
    resolved: ResolvedActivatedAccount,
    request: GetMaxSendableAmountJsonRpcRequest,
  ): Promise<GetMaxSendableAmountJsonRpcResponse> {
    const { onChainAccount } = resolved;
    const { assetId, scope } = request.params;

    const balance =
      onChainAccount.getAsset(assetId)?.balance ?? new BigNumber(0);

    if (balance.lte(0)) {
      return ZERO_AMOUNT;
    }

    const { units } = await this.#assetMetadataService.resolve(assetId);
    const { decimals } = units[0];

    try {
      await this.#transactionService.assertSenderCanCoverSendAmount({
        onChainAccount,
        scope,
        assetId,
        amount: balance,
        useCache: true,
      });

      return this.#toDisplayAmount(balance, decimals, assetId);
    } catch (error: unknown) {
      if (error instanceof InsufficientBalanceToCoverFeeException) {
        // The fee is the only reason the full balance cannot pass, so return
        // it: the UI can offer it as the max and the amount validation
        // explains why it cannot be sent.
        return this.#toDisplayAmount(balance, decimals, assetId);
      }

      if (error instanceof InsufficientBalanceException) {
        const maxAmount = new BigNumber(error.balance);
        if (maxAmount.lte(0)) {
          return ZERO_AMOUNT;
        }
        return this.#toDisplayAmount(maxAmount, decimals, assetId);
      }

      throw error;
    }
  }

  /**
   * Convert a ledger amount to a display amount for the response.
   *
   * @param amount - Native: drops. IOU: display units already.
   * @param decimals - Asset decimals from metadata.
   * @param assetId - Asset id used to pick native vs IOU formatting.
   * @returns The response with the display amount.
   */
  #toDisplayAmount(
    amount: BigNumber,
    decimals: number,
    assetId: MaxSendableAssetId,
  ): GetMaxSendableAmountJsonRpcResponse {
    if (isSlip44Id(assetId)) {
      return { amount: toDisplayBalance(amount, decimals) };
    }

    return { amount: formatIouAmount(amount) };
  }

  /**
   * Return `0` when the account is not activated instead of showing the activation prompt.
   *
   * @param _error - The account not activated error.
   * @param _request - The JSON-RPC request (unused).
   * @returns `{ amount: '0' }`.
   */
  protected override async handleAccountNotActivatedError(
    _error: AccountNotActivatedException,
    _request: GetMaxSendableAmountJsonRpcRequest,
  ): Promise<GetMaxSendableAmountJsonRpcResponse> {
    return ZERO_AMOUNT;
  }
}
