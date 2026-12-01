import type { Mocked } from 'vitest';

import { AppConfig } from '../../config';
import type {
  AccountService,
  XrplKeyringAccount,
} from '../../services/account';
import { generateMockXrplKeyringAccounts } from '../../services/account/__mocks__/account.fixtures';
import type { SynchronizeService } from '../../services/sync/SynchronizeService';
import { Duration, scheduleBackgroundEvent } from '../../utils';
import * as Utils from '../../utils';
import { logger } from '../../utils/logger';
import { BackgroundEventMethod } from './api';
import { SyncAccountsHandler } from './syncAccounts';

function accountAt(
  accounts: readonly XrplKeyringAccount[],
  index: number,
): XrplKeyringAccount {
  const account = accounts[index];
  if (account === undefined) {
    throw new Error(`Expected account at index ${index}`);
  }
  return account;
}

describe('SyncAccountsHandler', () => {
  const mockEntropySourceId = 'entropy-source-1';
  const mockAccounts = generateMockXrplKeyringAccounts(2, mockEntropySourceId);
  const firstAccount = accountAt(mockAccounts, 0);
  const secondAccount = accountAt(mockAccounts, 1);

  beforeEach(() => {
    vi.spyOn(Utils, 'scheduleBackgroundEvent').mockResolvedValue('scheduled');
  });

  function setupTest(): {
    handler: SyncAccountsHandler;
    accountService: Mocked<
      Pick<AccountService, 'getAllSelected' | 'findByIds'>
    >;
    synchronizeService: Mocked<Pick<SynchronizeService, 'synchronize'>>;
  } {
    const accountService: Mocked<
      Pick<AccountService, 'getAllSelected' | 'findByIds'>
    > = {
      getAllSelected: vi.fn(),
      findByIds: vi.fn(),
    };
    const synchronizeService: Mocked<Pick<SynchronizeService, 'synchronize'>> =
      {
        synchronize: vi.fn(),
      };

    const handler = new SyncAccountsHandler({
      logger,
      accountService: accountService as unknown as AccountService,
      synchronizeService: synchronizeService as unknown as SynchronizeService,
    });

    return {
      handler,
      accountService,
      synchronizeService,
    };
  }

  it('schedules background event for selected accounts with default duration', async () => {
    await SyncAccountsHandler.scheduleBackgroundEvent({
      accountIds: 'selected',
    });

    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: {
        accountIds: 'selected',
      },
      duration: Duration.OneSecond,
    });
  });

  it('schedules background event with the provided duration', async () => {
    const accountIds = [firstAccount.id];

    await SyncAccountsHandler.scheduleBackgroundEvent(
      { accountIds },
      Duration.FiveSeconds,
    );

    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: {
        accountIds,
      },
      duration: Duration.FiveSeconds,
    });
  });

  it('synchronizes selected accounts when accountIds is `selected`', async () => {
    const { handler, accountService, synchronizeService } = setupTest();
    const selectedAccounts = [firstAccount, secondAccount];
    accountService.getAllSelected.mockResolvedValue(selectedAccounts);

    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: { accountIds: 'selected' },
    };

    await handler.handle(request);

    expect(accountService.getAllSelected).toHaveBeenCalledTimes(1);
    expect(accountService.findByIds).not.toHaveBeenCalled();
    expect(synchronizeService.synchronize).toHaveBeenCalledWith(
      selectedAccounts,
      { scope: AppConfig.selectedNetwork },
    );
  });

  it('treats empty params object like selected accounts', async () => {
    const { handler, accountService, synchronizeService } = setupTest();
    const selectedAccounts = [firstAccount];
    accountService.getAllSelected.mockResolvedValue(selectedAccounts);

    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: {},
    };

    await handler.handle(request);

    expect(accountService.getAllSelected).toHaveBeenCalledTimes(1);
    expect(synchronizeService.synchronize).toHaveBeenCalledWith(
      selectedAccounts,
      { scope: AppConfig.selectedNetwork },
    );
  });

  it('synchronizes accounts fetched by ids when accountIds is an array of account ids', async () => {
    const { handler, accountService, synchronizeService } = setupTest();
    const accountIds = [firstAccount.id, secondAccount.id];
    const accountsByIds = [firstAccount];
    accountService.findByIds.mockResolvedValue(accountsByIds);

    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: { accountIds },
    };

    await handler.handle(request);

    expect(accountService.findByIds).toHaveBeenCalledWith(accountIds);
    expect(accountService.getAllSelected).not.toHaveBeenCalled();
    expect(synchronizeService.synchronize).toHaveBeenCalledWith(accountsByIds, {
      scope: AppConfig.selectedNetwork,
    });
  });
});
