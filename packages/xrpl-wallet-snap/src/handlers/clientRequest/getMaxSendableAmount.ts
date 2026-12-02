import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';

import type { AssetMetadataService } from '../../services/asset-metadata';
import type { AccountNotActivatedException } from '../../services/network/exceptions';
import { OnChainAssetType } from '../../services/on-chain-account';
import type { TransactionService } from '../../services/transaction';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  RequiresDestinationTagException,
  TrustlineExceedLimitException,
} from '../../services/transaction/exceptions';
import { TransactionAutofillerFillItems } from '../../services/transaction/TransactionAutofiller';
import { isSlip44Id, removeTrailingZeros, toDisplayBalance } from '../../utils';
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
   * Preflights a full-balance self-transfer via
   * {@link TransactionService.createValidatedSendTransaction}. Native XRP
   * balances are raw drops (including reserve); when the full amount fails,
   * `InsufficientBalanceException.balance` is the spendable remainder after
   * reserve + fee. IOU balances are already display units.
   *
   * @param resolved - Keyring account, persisted on-chain snapshot, and wallet.
   * @param request - JSON-RPC request with `accountId` and `assetId` (optional
   * `toAddress` is accepted; `scope` is derived from `assetId`).
   * @returns The maximum sendable amount, or `0` when no amount can pass.
   */
  protected async execute(
    resolved: ResolvedActivatedAccount,
    request: GetMaxSendableAmountJsonRpcRequest,
  ): Promise<GetMaxSendableAmountJsonRpcResponse> {
    const { onChainAccount } = resolved;
    const { assetId, scope } = request.params;

    const asset = onChainAccount.getAsset(assetId);
    const balance = asset?.balance ?? new BigNumber(0);

    // Zero balance, or issuer freeze (`freezePeer`), cannot send — return 0
    // instead of letting validation throw.
    if (
      balance.lte(0) ||
      (asset?.type === OnChainAssetType.Iou && asset.freezePeer === true)
    ) {
      return ZERO_AMOUNT;
    }

    const { units } = await this.#assetMetadataService.resolve(assetId);
    const { decimals } = units[0];

    try {
      await this.#transactionService.createValidatedSendTransaction({
        onChainAccount,
        scope,
        assetId,
        amount: balance,
        destination: onChainAccount.accountId,
        skipExceptions: [
          TrustlineExceedLimitException,
          RequiresDestinationTagException,
        ],
        useCache: true,
        autoFill: {
          fillItems: new Set([TransactionAutofillerFillItems.fee]),
        },
      });

      return this.#toDisplayAmount(balance, decimals, assetId);
    } catch (error: unknown) {
      if (error instanceof InsufficientBalanceToCoverFeeException) {
        return ZERO_AMOUNT;
      }

      if (error instanceof InsufficientBalanceException) {
        // Non-native assets pay the fee in XRP. A failed balance check means
        // the asset itself cannot cover the transfer.
        if (!isSlip44Id(assetId)) {
          return ZERO_AMOUNT;
        }

        // Fee/reserve leave `error.balance` as the largest sendable amount in drops.
        return this.#toDisplayAmount(
          new BigNumber(error.balance),
          decimals,
          assetId,
        );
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
    assetId: GetMaxSendableAmountJsonRpcRequest['params']['assetId'],
  ): GetMaxSendableAmountJsonRpcResponse {
    if (isSlip44Id(assetId)) {
      return { amount: toDisplayBalance(amount, decimals) };
    }

    return { amount: removeTrailingZeros(amount.toFixed()) };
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
