import type { EventEmitter } from '../../../infrastructure/event-emitter';
import { MOCK_SOLANA_KEYRING_ACCOUNT_0 } from '../../test/mocks/solana-keyring-accounts';
import { mockLogger } from '../__mocks__/logger';
import type { AccountsSynchronizer } from '../accounts';
import type { AccountsService } from '../accounts/AccountsService';
import { MonitoredAccountsInitializer } from './MonitoredAccountsInitializer';

describe('MonitoredAccountsInitializer', () => {
  it('synchronizes the selected accounts when the snap becomes active', async () => {
    let onActive: () => Promise<void> = vi.fn();
    const eventEmitter = {
      on: vi.fn((_event: string, listener: () => Promise<void>) => {
        onActive = listener;
      }),
    } as unknown as EventEmitter;
    const accountsService = {
      getAllSelected: vi
        .fn()
        .mockResolvedValue([MOCK_SOLANA_KEYRING_ACCOUNT_0]),
    } as unknown as AccountsService;
    const accountsSynchronizer = {
      synchronize: vi.fn().mockResolvedValue(undefined),
    } as unknown as AccountsSynchronizer;

    const initializer = new MonitoredAccountsInitializer(
      accountsService,
      accountsSynchronizer,
      eventEmitter,
      mockLogger,
    );

    expect(initializer).toBeInstanceOf(MonitoredAccountsInitializer);
    expect(eventEmitter.on).toHaveBeenCalledWith(
      'onActive',
      expect.any(Function),
    );

    await onActive();

    expect(accountsService.getAllSelected).toHaveBeenCalledOnce();
    expect(accountsSynchronizer.synchronize).toHaveBeenCalledExactlyOnceWith([
      MOCK_SOLANA_KEYRING_ACCOUNT_0,
    ]);
  });
});
