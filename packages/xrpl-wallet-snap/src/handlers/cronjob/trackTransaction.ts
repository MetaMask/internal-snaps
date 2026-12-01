import type { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  Duration,
  scheduleBackgroundEvent,
} from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';

import type { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import type { AccountService } from '../../services/account';
import {
  TransactionNotFoundException,
  NetworkServiceException,
} from '../../services/network';
import type { TransactionService } from '../../services/transaction';
import { isCompletedTransactionStatus } from '../../services/transaction/utils';
import { trackError } from '../../utils';
import type {
  TrackTransactionJsonRpcRequest,
  TrackTransactionParams,
} from './api';
import {
  BackgroundEventMethod,
  TrackTransactionJsonRpcRequestStruct,
} from './api';
import { CronjobBaseHandler } from './base';
import { SyncAccountsHandler } from './syncAccounts';

/**
 * Tracks transaction settlement on rippled. Each cron run fetches the transaction once
 * via {@link TransactionService.fetchTransaction}, reschedules via `scheduleBackgroundEvent`
 * when the tx is not found yet or the request fails, then schedules account sync when the
 * status is terminal (confirmed or failed).
 */
export class TrackTransactionHandler extends CronjobBaseHandler<TrackTransactionJsonRpcRequest> {
  static async scheduleBackgroundEvent(
    params: TrackTransactionParams,
    duration: Duration = Duration.FiveSeconds,
  ): Promise<void> {
    await scheduleBackgroundEvent({
      method: BackgroundEventMethod.TrackTransaction,
      params,
      duration,
    });
  }

  readonly #transactionService: TransactionService;

  readonly #accountService: AccountService;

  readonly #analyticsService: AnalyticsService;

  constructor({
    logger,
    transactionService,
    accountService,
    analyticsService,
  }: {
    logger: Logger;
    transactionService: TransactionService;
    accountService: AccountService;
    analyticsService: AnalyticsService;
  }) {
    const prefixedLogger = logger.withPrefix('[TrackTransactionHandler]');
    super({
      logger: prefixedLogger,
      requestStruct: TrackTransactionJsonRpcRequestStruct,
    });
    this.#transactionService = transactionService;
    this.#accountService = accountService;
    this.#analyticsService = analyticsService;
  }

  /**
   * @param request - Cron job JSON-RPC request carrying `txId`, `scope`, and `accountIdsOrAddresses`.
   */
  protected async handleCronJobRequest(
    request: TrackTransactionJsonRpcRequest,
  ): Promise<void> {
    // Superstruct has already validated accountIdsOrAddresses: the first entry is the sender UUID.
    const {
      scope,
      txId,
      accountIdsOrAddresses,
      attempt = 0,
      transactionType,
    } = request.params;

    this.logger.debug('Tracking transaction', {
      txId,
      scope,
      attempt,
    });

    try {
      // fetchTransaction throws TransactionNotFoundException until rippled has the tx.
      const transaction = await this.#transactionService.fetchTransaction(
        txId,
        scope,
      );

      // Only synchronize once the ledger reports a terminal status.
      // Unvalidated `tx` results map to Submitted — keep polling until validated.
      if (isCompletedTransactionStatus(transaction.status)) {
        await this.#synchronize(
          scope,
          accountIdsOrAddresses,
          transactionType,
          transaction.status,
        );
      } else {
        this.logger.debug(
          'Transaction found but not yet validated; rescheduling tracking',
          {
            txId,
            scope,
            status: transaction.status,
            attempt,
          },
        );
        await this.#rescheduleWhenNotFound({
          txId,
          scope,
          accountIdsOrAddresses,
          attempt,
          transactionType,
        });
      }
    } catch (error: unknown) {
      // Reschedule when the transaction is not found or the network request fails.
      if (
        error instanceof TransactionNotFoundException ||
        error instanceof NetworkServiceException
      ) {
        await this.#rescheduleWhenNotFound({
          txId,
          scope,
          accountIdsOrAddresses,
          attempt,
          transactionType,
        });
        return;
      }
      // For other errors, stop here; the synchronize cron job can recover later.
      this.logger.warn('Unexpected error when tracking transaction', {
        error,
        txId,
        scope,
        attempt,
      });

      await trackError(error);
    }
  }

  /**
   * Reschedules the track job when rippled has not returned the tx yet and budget remains.
   *
   * @param params - Inputs for the follow-up background event.
   * @param params.txId - Transaction hash to keep tracking.
   * @param params.scope - CAIP-2 chain id for the network.
   * @param params.accountIdsOrAddresses - Sender account id and optional receiver address passed through to settlement.
   * @param params.attempt - Current track cron attempt (matches serialized `attempt` param).
   * @param params.transactionType - Classification resolved at submit time, forwarded when present.
   */
  async #rescheduleWhenNotFound(params: TrackTransactionParams): Promise<void> {
    const {
      txId,
      scope,
      attempt = 0,
      accountIdsOrAddresses,
      transactionType,
    } = params;
    const maxReschedules = AppConfig.transaction.trackTransactionMaxReschedules;

    if (attempt < maxReschedules) {
      this.logger.debug('Retrying transaction tracking job', {
        txId,
        scope,
        attempt,
        maxReschedules,
      });

      await TrackTransactionHandler.scheduleBackgroundEvent(
        {
          txId,
          scope,
          accountIdsOrAddresses,
          attempt: attempt + 1,
          ...(transactionType === undefined ? {} : { transactionType }),
        },
        Duration.TwoSeconds,
      );
      return;
    }

    this.logger.warn('Max tracking attempts reached', {
      txId,
      scope,
      attempt,
      maxReschedules,
    });
  }

  /**
   * Emits the finalized event and synchronizes the affected keyring accounts.
   *
   * @param scope - CAIP-2 chain id for the network.
   * @param accountIdsOrAddresses - Sender account id and optional receiver address.
   * @param transactionType - Classification resolved at submit time, forwarded when present.
   * @param transactionStatus - Terminal ledger status (confirmed or failed), forwarded so the
   * finalized event distinguishes a failed transaction from a successful one.
   */
  async #synchronize(
    scope: KnownCaip2ChainId,
    accountIdsOrAddresses: TrackTransactionParams['accountIdsOrAddresses'],
    transactionType: TransactionType | undefined,
    transactionStatus: TransactionStatus,
  ): Promise<void> {
    // The first entry is the sender account UUID (validated by Superstruct).
    const senderAccountId = accountIdsOrAddresses[0];
    const senderAccount = await this.#accountService.findById(senderAccountId);
    if (!senderAccount) {
      this.logger.warn('Sender account not found, skipping synchronization', {
        scope,
        senderAccountId,
      });
      return;
    }

    await this.#analyticsService.trackTransactionFinalized({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: senderAccount.type,
      chainIdCaip: scope,
      transactionStatus,
      ...(transactionType === undefined ? {} : { transactionType }),
    });

    const accountsToSynchronize = [senderAccount];

    // The optional second entry is the receiver Xrpl address.
    const receiverAccountAddress = accountIdsOrAddresses[1];
    if (
      receiverAccountAddress &&
      receiverAccountAddress !== senderAccount.address
    ) {
      const receiverAccount = await this.#accountService.findByAddressAndScope(
        receiverAccountAddress,
        scope,
      );
      // The receiver may not be in the keyring; absence is not an error.
      if (receiverAccount) {
        accountsToSynchronize.push(receiverAccount);
      }
    }

    // Account sync still lives on the synchronizeAccounts cron; schedule it for
    // the accounts this settlement touched.
    await SyncAccountsHandler.scheduleBackgroundEvent({
      accountIds: accountsToSynchronize.map((account) => account.id),
    });
  }
}
