import type { IStateManager } from '@metamask/snap-networks-utils';

import type { EventEmitter } from '../../../infrastructure';
import type { UnencryptedStateValue } from './stateTypes';

/**
 * Registers the legacy state migration on Snap lifecycle events.
 *
 * @param eventEmitter - The Snap lifecycle event emitter.
 * @param state - The Snap state manager.
 */
export const registerStateMigration = (
  eventEmitter: EventEmitter,
  state: Pick<IStateManager<UnencryptedStateValue>, 'deleteKeys' | 'getKey'>,
): void => {
  const migrateState = async (): Promise<void> => {
    const subscriptions =
      await state.getKey<UnencryptedStateValue['subscriptions']>(
        'subscriptions',
      );

    // Balance subscriptions belonged to the removed KeyringAccountMonitor.
    const staleSubscriptionKeys = Object.values(subscriptions ?? {})
      .filter(
        ({ method }) =>
          method === 'accountSubscribe' || method === 'programSubscribe',
      )
      .map(({ id }) => `subscriptions.${id}`);

    await state.deleteKeys([
      'assets',
      'assetEntities',
      ...staleSubscriptionKeys,
    ]);
  };

  eventEmitter.on('onStart', migrateState);
  eventEmitter.on('onUpdate', migrateState);
  eventEmitter.on('onInstall', migrateState);
};
