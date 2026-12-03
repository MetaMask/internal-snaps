import { UuidStruct } from '@metamask/snap-networks-utils';
import type { Logger } from '@metamask/snap-networks-utils';
import type { Infer } from '@metamask/superstruct';
import { enums, nonempty, string, type, union } from '@metamask/superstruct';
import type { Json } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';

import {
  KnownCaip2ChainIdStruct,
  ValidDestinationTagStruct,
} from '../../../api';
import type { AssetMetadataService } from '../../../services/asset-metadata';
import type { OnChainAccountService } from '../../../services/on-chain-account';
import type {
  Transaction,
  TransactionService,
} from '../../../services/transaction';
import { FetchStatus } from '../../../ui/confirmation/api';
import { formatFeeData } from '../../../ui/confirmation/utils';
import { toLedgerSendAmount } from '../../../utils/currency';
import type { AccountResolver } from '../../accountResolver';
import { ResolveAccountSource } from '../../accountResolver';
import {
  ChangeMptOptJsonRpcRequestStruct,
  ChangeTrustOptAction,
  ChangeTrustOptJsonRpcRequestStruct,
  ClientRequestMethod,
  ConfirmSendJsonRpcRequestStruct,
} from '../../clientRequest/api';
import {
  getTxnErrorMessageKey,
  resolveChangeTrustLimit,
} from '../../clientRequest/utils';
import { ConfirmationContextRefresherKey } from './api';
import type {
  ConfirmationContextRefreshResult,
  ConfirmationDataContext,
  ContextWithSecurityScan,
  IConfirmationContextRefresher,
} from './api';

/**
 * Context required to re-validate the pending transaction (time bounds, fees,
 * balance) against the latest on-chain state while the confirmation dialog is open.
 */
export const ContextWithTransactionValidationStruct = type({
  transaction: nonempty(string()),
  // Literal values mirror UI FetchStatus (avoid Object.values circular-init risk).
  transactionsFetchStatus: enums(['initial', 'fetching', 'fetched', 'error']),
  accountId: UuidStruct,
  scope: KnownCaip2ChainIdStruct,
  // Only send, change-trust, and change-mpt transactions are re-validated.
  request: union([
    ConfirmSendJsonRpcRequestStruct,
    ChangeTrustOptJsonRpcRequestStruct,
    ChangeMptOptJsonRpcRequestStruct,
  ]),
});

export type ContextWithTransactionValidation = Infer<
  typeof ContextWithTransactionValidationStruct
>;

type TransactionValidationContext = ConfirmationDataContext &
  ContextWithTransactionValidation &
  Partial<ContextWithSecurityScan> & {
    // origin is always present on the rendered confirmation context
    // (ConfirmationBaseProps.origin), but isn't part of the validation struct.
    origin?: string;
    // UI-owned destinationTag saved via DestinationTagEdit (not on confirmSend RPC params).
    destinationTag?: string;
  };

/**
 * Re-validates the pending transaction while the sign confirmation dialog is open.
 * Transaction slice of the confirmation context refresh pipeline; on every cycle
 * it rebuilds against the latest on-chain account state and propagates the fresh
 * envelope to the security-scan request for the scan refresher.
 */
export class ConfirmationTransactionRefresher implements IConfirmationContextRefresher {
  readonly key = ConfirmationContextRefresherKey.Transaction;

  readonly #transactionService: TransactionService;

  readonly #assetMetadataService: AssetMetadataService;

  readonly #onChainAccountService: OnChainAccountService;

  readonly #accountResolver: AccountResolver;

  readonly #logger: Logger;

  constructor({
    logger,
    transactionService,
    assetMetadataService,
    onChainAccountService,
    accountResolver,
  }: {
    logger: Logger;
    transactionService: TransactionService;
    assetMetadataService: AssetMetadataService;
    onChainAccountService: OnChainAccountService;
    accountResolver: AccountResolver;
  }) {
    this.#transactionService = transactionService;
    this.#assetMetadataService = assetMetadataService;
    this.#onChainAccountService = onChainAccountService;
    this.#accountResolver = accountResolver;
    this.#logger = logger.withPrefix('[🔄 ConfirmationTransactionRefresher]');
  }

  shouldFetch(ctx: ConfirmationDataContext): boolean {
    if (!this.isValidContext(ctx)) {
      return false;
    }
    const validationCtx = ctx as TransactionValidationContext;
    // A prior cycle already marked the transaction invalid; nothing to re-fetch.
    return validationCtx.transactionsFetchStatus !== FetchStatus.Error;
  }

  recoveryResult(
    ctx: ConfirmationDataContext,
  ): ConfirmationContextRefreshResult {
    const validationCtx = ctx as TransactionValidationContext;
    if (validationCtx.transactionsFetchStatus !== FetchStatus.Fetching) {
      return null;
    }

    return {
      result: { transactionsFetchStatus: FetchStatus.Fetched },
      reschedule: false,
    };
  }

  async refresh(
    ctx: ConfirmationDataContext,
  ): Promise<ConfirmationContextRefreshResult> {
    const validationCtx = ctx as TransactionValidationContext;
    const {
      request,
      accountId,
      scope,
      securityScanRequest,
      origin,
      destinationTag,
    } = validationCtx;
    // Use the scan request address as Default if it is present.
    let accountAddress = securityScanRequest?.accountAddress ?? '';

    try {
      // Load the sender from the network so validation uses current sequence and balances.
      const { onChainAccount } = await this.#accountResolver.resolveAccount({
        accountId,
        scope,
        options: {
          onChainAccount: {
            load: true,
            source: ResolveAccountSource.OnChain,
          },
          wallet: false,
        },
      });
      accountAddress = onChainAccount.accountId;

      // Always rebuild the transaction, to make sure the transaction is up to date with the latest account state.
      let rebuiltTransaction: Transaction;
      switch (request.method) {
        case ClientRequestMethod.ConfirmSend: {
          const assetMetadata = await this.#assetMetadataService.resolve(
            request.params.assetId,
          );
          await this.#onChainAccountService.bindAssetsBalancesFromOnChain(
            onChainAccount,
            scope,
            [request.params.assetId],
          );
          const { decimals } = assetMetadata.units[0];
          const amount = toLedgerSendAmount(
            request.params.assetId,
            new BigNumber(request.params.amount),
            decimals,
          );
          // Throws on insufficient balance, inactive destination, or fee estimate failure.
          ({ transaction: rebuiltTransaction } =
            await this.#transactionService.createValidatedSendTransaction({
              onChainAccount,
              scope,
              assetId: request.params.assetId,
              destination: request.params.toAddress,
              amount,
              destinationTag:
                destinationTag === undefined ||
                destinationTag === null ||
                (typeof destinationTag === 'string' &&
                  destinationTag.trim() === '')
                  ? undefined
                  : ValidDestinationTagStruct.create(destinationTag),
            }));
          break;
        }
        case ClientRequestMethod.ChangeTrustOpt:
          await this.#onChainAccountService.bindAssetsBalancesFromOnChain(
            onChainAccount,
            scope,
            [request.params.assetId],
          );
          // Throws when change-trust limits or account state are no longer valid.
          rebuiltTransaction =
            await this.#transactionService.createValidatedChangeTrustTransaction(
              {
                onChainAccount,
                scope,
                assetId: request.params.assetId,
                limit: resolveChangeTrustLimit(
                  request.params.action,
                  request.params.action === ChangeTrustOptAction.Add
                    ? request.params.limit
                    : undefined,
                ),
              },
            );
          break;
        case ClientRequestMethod.ChangeMptOpt:
          await this.#onChainAccountService.bindAssetsBalancesFromOnChain(
            onChainAccount,
            scope,
            [request.params.assetId],
          );
          // Throws when MPT authorize/unauthorize or account state are no longer valid.
          rebuiltTransaction =
            await this.#transactionService.createValidatedMptAuthorizeTransaction(
              {
                onChainAccount,
                scope,
                assetId: request.params.assetId,
                authorize: request.params.status,
              },
            );
          break;
        default:
          throw new Error('Unsupported request method for transaction refresh');
      }

      const rebuiltTransactionString = rebuiltTransaction.toString();
      // Keep the confirmation fee row in sync with the latest network estimate.
      // Post-confirm buffer still baselines on the open-time draft fee.
      const fee = rebuiltTransaction.fee.toFixed(0);

      return {
        result: {
          feeData: formatFeeData(scope, fee),
          securityScanRequest: {
            accountAddress:
              securityScanRequest?.accountAddress ?? accountAddress,
            origin: securityScanRequest?.origin ?? origin ?? '',
            scope,
            transaction: rebuiltTransactionString,
          },
        },
        reschedule: true,
      };
    } catch (error: unknown) {
      this.#logger.error(
        'Error re-validating confirmation transaction:',
        error,
      );
      return {
        result: {
          transactionsFetchStatus: FetchStatus.Error,
          errorMessage: getTxnErrorMessageKey(error, accountAddress),
          // Clear the scan loading state in the confirmation UI + skip the security scan request.
          scanFetchStatus: FetchStatus.Error,
        },
        reschedule: false,
        pause: true,
      };
    }
  }

  isValidContext(ctx: Record<string, Json>): boolean {
    return ContextWithTransactionValidationStruct.is(ctx);
  }
}
