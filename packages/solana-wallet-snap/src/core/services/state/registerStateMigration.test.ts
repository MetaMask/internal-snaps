import type { IStateManager } from '@metamask/snap-networks-utils';

import { EventEmitter } from '../../../infrastructure/event-emitter/EventEmitter';
import { mockLogger } from '../__mocks__/logger';
import { registerStateMigration } from './registerStateMigration';
import type { UnencryptedStateValue } from './stateTypes';

describe('registerStateMigration', () => {
  const createState = (
    subscriptions?: Record<string, unknown>,
  ): Pick<IStateManager<UnencryptedStateValue>, 'deleteKeys' | 'getKey'> => ({
    getKey: vi.fn().mockResolvedValue(subscriptions),
    deleteKeys: vi.fn().mockResolvedValue(undefined),
  });

  it.each(['onStart', 'onUpdate', 'onInstall'])(
    'deletes the legacy assets state on %s',
    async (event) => {
      const eventEmitter = new EventEmitter(mockLogger);
      const state = createState();

      registerStateMigration(eventEmitter, state);
      // eslint-disable-next-line n/no-sync
      await eventEmitter.emitSync(event);

      expect(state.deleteKeys).toHaveBeenCalledWith([
        'assets',
        'assetEntities',
      ]);
    },
  );

  it('deletes the balance subscriptions left by the removed account monitor', async () => {
    const eventEmitter = new EventEmitter(mockLogger);
    const state = createState({
      'account-sub': { id: 'account-sub', method: 'accountSubscribe' },
      'program-sub': { id: 'program-sub', method: 'programSubscribe' },
      'signature-sub': {
        id: 'signature-sub',
        method: 'signatureSubscribe',
      },
    });

    registerStateMigration(eventEmitter, state);
    // eslint-disable-next-line n/no-sync
    await eventEmitter.emitSync('onStart');

    expect(state.deleteKeys).toHaveBeenCalledWith([
      'assets',
      'assetEntities',
      'subscriptions.account-sub',
      'subscriptions.program-sub',
    ]);
  });
});
