import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';

import type { AssetMetadataService } from '../../services/asset-metadata';
import type { AccountNotActivatedException } from '../../services/network/exceptions';
import type { TransactionService } from '../../services/transaction';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  RequiresDestinationTagException,
  TrustlineExceedLimitException,
} from '../../services/transaction/exceptions';
import { TransactionAutofillerFillItems } from '../../services/transaction/TransactionAutofiller';
import { toLedgerSendAmount } from '../../utils';
import type {
  AccountResolver,
  ResolvedActivatedAccount,
} from '../accountResolver';
import { RESOLVE_ACCOUNT_FULL_FROM_KEYRING_STATE } from '../accountResolver';
import type {
  OnAmountInputJsonRpcRequest,
  OnAmountInputJsonRpcResponse,
} from './api';
import {
  MultiChainSendErrorCodes,
  OnAmountInputJsonRpcRequestStruct,
  OnAmountInputJsonRpcResponseStruct,
} from './api';
import { BaseClientRequestHandler } from './base/base';

export class OnAmountInputHandler extends BaseClientRequestHandler<
  OnAmountInputJsonRpcRequest,
  OnAmountInputJsonRpcResponse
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
    const prefixedLogger = logger.withPrefix('[💰 OnAmountInputHandler]');
    super({
      accountResolver,
      logger: prefixedLogger,
      requestStruct: OnAmountInputJsonRpcRequestStruct,
      responseStruct: OnAmountInputJsonRpcResponseStruct,
      resolveAccountOptions: RESOLVE_ACCOUNT_FULL_FROM_KEYRING_STATE,
    });
    this.#assetMetadataService = assetMetadataService;
    this.#transactionService = transactionService;
  }

  /**
   * Preflight-validates a send amount for an asset transfer by building a
   * validated send transaction (balance and fee checks only; nothing is signed
   * or submitted). Uses cached network reads and fee-only autofill so repeated
   * amount checks stay responsive.
   *
   * @param resolved - Keyring account, persisted on-chain snapshot, and wallet.
   * @param request - JSON-RPC request with `assetId` and `value` (positive amount string). Optional `toAddress` is ignored; destination validation happens in `confirmSend` (`scope` is derived from `assetId`).
   * @returns Validation result with `valid` and optional error codes.
   */
  protected async execute(
    resolved: ResolvedActivatedAccount,
    request: OnAmountInputJsonRpcRequest,
  ): Promise<OnAmountInputJsonRpcResponse> {
    try {
      const { onChainAccount } = resolved;
      const { assetId, value, scope } = request.params;
      const { units } = await this.#assetMetadataService.resolve(assetId);
      const { decimals } = units[0];

      const ledgerAmount = toLedgerSendAmount(
        assetId,
        new BigNumber(value),
        decimals,
      );

      await this.#transactionService.createValidatedSendTransaction({
        onChainAccount,
        scope,
        assetId,
        amount: ledgerAmount,
        // Always use self account as destination to bypass the error from the destination validation.
        // We validate the destination in the send transaction handler.
        destination: onChainAccount.accountId,
        // Skip dest-tag / trust-line limit checks for self-sends (amount-only preflight).
        skipExceptions: [
          TrustlineExceedLimitException,
          RequiresDestinationTagException,
        ],
        // Use cached network reads so repeated amount checks stay fast.
        useCache: true,
        autoFill: {
          fillItems: new Set([
            // Only fill fee to avoid unnecessary network reads.
            TransactionAutofillerFillItems.fee,
          ]),
        },
      });

      return {
        valid: true,
        errors: [],
      };
    } catch (error: unknown) {
      // Called on every amount change while the user types. Return structured
      // validation errors without tracking to reduce Sentry noise — insufficient
      // balance is expected during entry. Other failures also return invalid
      // without tracking; confirmSend tracks unexpected errors on submit.
      if (error instanceof InsufficientBalanceException) {
        return {
          valid: false,
          errors: [{ code: MultiChainSendErrorCodes.InsufficientBalance }],
        };
      }
      if (error instanceof InsufficientBalanceToCoverFeeException) {
        return {
          valid: false,
          errors: [
            { code: MultiChainSendErrorCodes.InsufficientBalanceToCoverFee },
          ],
        };
      }

      return {
        valid: false,
        errors: [{ code: MultiChainSendErrorCodes.Invalid }],
      };
    }
  }

  /**
   * Override the base handler to return invalid when the account is not activated.
   * Instead of showing the account not activated alert, it returns an invalid response.
   *
   * @param _error - The error to handle.
   * @param _request - The JSON-RPC request (unused for this handler).
   * @returns The invalid response when the account is not activated.
   */
  protected override async handleAccountNotActivatedError(
    _error: AccountNotActivatedException,
    _request: OnAmountInputJsonRpcRequest,
  ): Promise<OnAmountInputJsonRpcResponse> {
    return {
      valid: false,
      errors: [{ code: MultiChainSendErrorCodes.Invalid }],
    };
  }
}
