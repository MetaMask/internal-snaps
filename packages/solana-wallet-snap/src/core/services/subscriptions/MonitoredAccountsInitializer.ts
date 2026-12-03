import type { Logger } from '@metamask/snap-networks-utils';

import type { EventEmitter } from '../../../infrastructure/event-emitter';
import type { AccountsSynchronizer } from '../accounts';
import type { AccountsService } from '../accounts/AccountsService';

/**
 * Synchronizes the selected accounts when the snap becomes active, so their
 * transaction history is refreshed.
 */
export class MonitoredAccountsInitializer {
  readonly #accountsService: AccountsService;

  readonly #accountsSynchronizer: AccountsSynchronizer;

  readonly #eventEmitter: EventEmitter;

  readonly #logger: Logger;

  constructor(
    accountsService: AccountsService,
    accountsSynchronizer: AccountsSynchronizer,
    eventEmitter: EventEmitter,
    logger: Logger,
  ) {
    this.#accountsService = accountsService;
    this.#accountsSynchronizer = accountsSynchronizer;
    this.#eventEmitter = eventEmitter;
    this.#logger = logger.withPrefix('[🥾 MonitoredAccountsInitializer]');

    this.#bindHandlers();
  }

  #bindHandlers(): void {
    this.#eventEmitter.on('onActive', this.#syncSelectedAccounts.bind(this));
  }

  async #syncSelectedAccounts(): Promise<void> {
    this.#logger.info('Synchronizing the selected accounts');

    const selectedAccounts = await this.#accountsService.getAllSelected();

    await this.#accountsSynchronizer.synchronize(selectedAccounts);
  }
}
