import type { Logger } from '@metamask/snap-networks-utils';
import { E_ALREADY_LOCKED, Mutex, tryAcquire } from 'async-mutex';

import type { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import { BackgroundEventMethod } from '../../handlers/cronjob/api';
import { Duration, scheduleBackgroundEvent, trackError } from '../../utils';
import type { XrplKeyringAccount } from '../account';
import type { AssetMetadataService } from '../asset-metadata';
import { AccountNotActivatedException } from '../network';
import type { OnChainAccountService } from '../on-chain-account';
import type { TransactionService } from '../transaction';
import type { ActivatedAccountPair, SynchronizeOptions } from './api';

/**
 * Orchestrates XRPL wallet synchronization: transaction history for activated
 * accounts, plus the token-API asset catalog (via {@link synchronizeAssets}).
 */
export class SynchronizeService {
  readonly #logger: Logger;

  readonly #onChainAccountService: OnChainAccountService;

  readonly #transactionService: TransactionService;

  readonly #assetMetadataService: AssetMetadataService;

  readonly #synchronizeMutex = new Mutex();

  /** Account ids currently inside an exclusive sync run. */
  readonly #accountsInSync = new Set<string>();

  constructor({
    logger,
    onChainAccountService,
    assetMetadataService,
    transactionService,
  }: {
    logger: Logger;
    onChainAccountService: OnChainAccountService;
    assetMetadataService: AssetMetadataService;
    transactionService: TransactionService;
  }) {
    this.#logger = logger.withPrefix('[🔄 SynchronizeService]');
    this.#onChainAccountService = onChainAccountService;
    this.#transactionService = transactionService;
    this.#assetMetadataService = assetMetadataService;
  }

  /**
   * Synchronizes transaction history for activated keyring accounts.
   *
   * Loads on-chain account snapshots (to skip unfunded accounts), then runs
   * transaction sync when enabled. Per-task failures are logged and do not fail
   * the overall run.
   *
   * Only one sync runs at a time. Overlapping requests for accounts already in
   * sync are skipped (common during onboarding) to avoid Snap request timeouts.
   * Requests for accounts not currently syncing — e.g. after an account switch —
   * are scheduled as a short background event instead of waiting on the mutex or
   * waiting for the next declarative cron interval.
   *
   * @param accounts - Keyring accounts to synchronize.
   * @param options - Optional flags for scope and whether to sync transactions.
   * Defaults to synchronizing transactions on the selected network.
   */
  async synchronize(
    accounts: XrplKeyringAccount[],
    options?: SynchronizeOptions,
  ): Promise<void> {
    const { syncTransactions = true, scope = AppConfig.selectedNetwork } =
      options ?? {};

    if (accounts.length === 0) {
      this.#logger.debug('No accounts to synchronize');
      return;
    }

    if (!syncTransactions) {
      this.#logger.debug('Transaction sync disabled; nothing to run');
      return;
    }

    const startTime = Date.now();
    try {
      await tryAcquire(this.#synchronizeMutex).runExclusive(async () => {
        this.#logger.debug('Synchronize started', { startTime });

        for (const account of accounts) {
          this.#accountsInSync.add(account.id);
        }

        try {
          const activatedAccountPairs = await this.#loadActivatedPairsSafe(
            accounts,
            scope,
          );

          try {
            await this.#transactionService.synchronize(
              activatedAccountPairs,
              scope,
            );
          } catch (error: unknown) {
            await trackError(error);
            this.#logger.error('Failed to synchronize transactions', {
              error,
            });
          }
        } finally {
          this.#accountsInSync.clear();
          this.#logger.debug('Synchronize finished', {
            duration: Date.now() - startTime,
          });
        }
      });
    } catch (error: unknown) {
      if (error === E_ALREADY_LOCKED) {
        await this.#handleBusySynchronize(accounts);
        return;
      }

      this.#logger.error('Synchronize failed', { error });
      await trackError(error);
    }
  }

  /**
   * When a sync is already running: skip accounts already in that run; schedule a
   * background sync for any remaining accounts (e.g. after an account switch).
   *
   * @param accounts - Accounts from the overlapping synchronize call.
   */
  async #handleBusySynchronize(accounts: XrplKeyringAccount[]): Promise<void> {
    const accountsToSchedule = accounts.filter(
      (account) => !this.#accountsInSync.has(account.id),
    );

    if (accountsToSchedule.length === 0) {
      this.#logger.debug(
        'Synchronize already in progress for requested accounts, skipping',
      );
      return;
    }

    const accountIds = accountsToSchedule.map((account) => account.id);
    this.#logger.debug(
      'Synchronize already in progress for other accounts; scheduling delayed sync',
      { accountIds },
    );

    await scheduleBackgroundEvent({
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: { accountIds },
      // Longer than a typical exclusive sync so the mutex is free when this fires;
      // if still busy, the delayed run will skip or reschedule again.
      duration: Duration.TwoSeconds,
    });
  }

  /**
   * Fetches and persists the full asset catalog from the token API for the given scope.
   *
   * Intended for the declarative `synchronizeAssets` cron job. Failures are logged and
   * do not propagate to the caller.
   *
   * @param scope - CAIP-2 network to synchronize asset metadata for.
   */
  async synchronizeAssets(scope: KnownCaip2ChainId): Promise<void> {
    try {
      await this.#assetMetadataService.synchronize(scope);
    } catch (error: unknown) {
      await trackError(error);

      this.#logger.error('Failed to synchronize assets', {
        error,
      });
    }
  }

  /**
   * Loads each account from the ledger; skips unfunded accounts and logs other failures.
   *
   * @param accounts - Keyring accounts to load.
   * @param scope - CAIP-2 network to query.
   * @returns Activated account pairs for transaction sync.
   */
  async #loadActivatedPairsSafe(
    accounts: XrplKeyringAccount[],
    scope: KnownCaip2ChainId,
  ): Promise<ActivatedAccountPair[]> {
    this.#logger.debug('number of accounts to synchronize', {
      noOfAccounts: accounts.length,
    });

    const results = await Promise.all(
      accounts.map(async (account): Promise<ActivatedAccountPair | null> => {
        try {
          return {
            keyringAccount: account,
            onChainAccount: await this.#onChainAccountService.fetchAccount({
              accountAddress: account.address,
              scope,
            }),
          };
        } catch (error: unknown) {
          // Only capture the error if it is unexpected.
          // AccountNotActivatedException is expected when the account is not activated yet.
          if (!(error instanceof AccountNotActivatedException)) {
            await trackError(error);

            this.#logger.error('Failed to load account for sync', {
              error,
              accountAddress: account.address,
              scope,
            });
          }
          return null;
        }
      }),
    );

    const pairs: ActivatedAccountPair[] = results.filter(
      (result): result is ActivatedAccountPair => result !== null,
    );

    this.#logger.debug('number of activated account pairs', {
      noOfAccounts: pairs.length,
    });

    return pairs;
  }
}
