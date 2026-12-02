import type { Mock } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { BackgroundEventMethod } from '../../handlers/cronjob/api';
import { Duration, scheduleBackgroundEvent } from '../../utils';
import * as Utils from '../../utils';
import { logger } from '../../utils/logger';
import type { XrplKeyringAccount } from '../account';
import type { AssetMetadataService } from '../asset-metadata';
import { AccountNotActivatedException } from '../network';
import type { OnChainAccountService } from '../on-chain-account';
import { OnChainAccount } from '../on-chain-account/OnChainAccount';
import type { TransactionService } from '../transaction';
import { SynchronizeService } from './SynchronizeService';

const scope = KnownCaip2ChainId.Mainnet;

// Do not `vi.mock('../../config')` here: package Vitest runs with `isolate:
// false`, so a partial AppConfig mock would leak into later files in the same
// worker (e.g. AssetMetadataService reading `AppConfig.api.staticApi`).

const mockAccount = (
  id: string,
  address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
): XrplKeyringAccount =>
  ({
    id,
    address,
  }) as XrplKeyringAccount;

const mockOnChainAccount = (account: XrplKeyringAccount): OnChainAccount =>
  new OnChainAccount({
    accountId: account.address,
    sequenceNumber: '1',
    scope,
  });

describe('SynchronizeService', () => {
  beforeEach(() => {
    vi.spyOn(Utils, 'scheduleBackgroundEvent').mockResolvedValue('scheduled');
  });

  const setup = (): {
    service: SynchronizeService;
    fetchAccount: Mock<() => Promise<OnChainAccount>>;
    synchronizeTransactions: ReturnType<typeof vi.fn>;
    synchronizeAssets: ReturnType<typeof vi.fn>;
    assetMetadataService: AssetMetadataService;
  } => {
    const fetchAccount = vi.fn<() => Promise<OnChainAccount>>();
    const onChainAccountService = {
      fetchAccount,
    } as unknown as OnChainAccountService;

    const synchronizeTransactions = vi.fn().mockResolvedValue(undefined);
    const transactionService = {
      synchronize: synchronizeTransactions,
    } as unknown as TransactionService;

    const synchronizeAssets = vi.fn().mockResolvedValue(undefined);
    const assetMetadataService = {
      synchronize: synchronizeAssets,
    } as unknown as AssetMetadataService;

    const service = new SynchronizeService({
      logger,
      onChainAccountService,
      assetMetadataService,
      transactionService,
    });

    return {
      service,
      fetchAccount,
      synchronizeTransactions,
      synchronizeAssets,
      assetMetadataService,
    };
  };

  it('returns early when no accounts are provided', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();

    await service.synchronize([]);

    expect(fetchAccount).not.toHaveBeenCalled();
    expect(synchronizeTransactions).not.toHaveBeenCalled();
  });

  it('returns early when transaction sync is disabled', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-1');

    await service.synchronize([account], {
      scope,
      syncTransactions: false,
    });

    expect(fetchAccount).not.toHaveBeenCalled();
    expect(synchronizeTransactions).not.toHaveBeenCalled();
  });

  it('synchronizes transactions for funded accounts', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-1');
    const onChainAccount = mockOnChainAccount(account);
    fetchAccount.mockResolvedValue(onChainAccount);

    await service.synchronize([account], {
      scope,
      syncTransactions: true,
    });

    expect(fetchAccount).toHaveBeenCalledWith({
      accountAddress: account.address,
      scope,
    });
    expect(synchronizeTransactions).toHaveBeenCalledWith(
      [{ keyringAccount: account, onChainAccount }],
      scope,
    );
  });

  it('skips unfunded accounts without failing the sync', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-unfunded');
    fetchAccount.mockRejectedValue(
      new AccountNotActivatedException(account.address, scope),
    );

    await service.synchronize([account], { scope });

    expect(synchronizeTransactions).toHaveBeenCalledWith([], scope);
  });

  it('logs when loading an account fails unexpectedly and continues', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-error');
    const resolveError = new Error('ledger unavailable');
    fetchAccount.mockRejectedValue(resolveError);

    await service.synchronize([account], { scope });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(' SynchronizeService]'),
      'Failed to load account for sync',
      {
        error: resolveError,
        accountAddress: account.address,
        scope,
      },
    );
    expect(synchronizeTransactions).toHaveBeenCalledWith([], scope);
  });

  it('defaults scope to the selected network', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-default-scope');
    const onChainAccount = mockOnChainAccount(account);
    fetchAccount.mockResolvedValue(onChainAccount);

    await service.synchronize([account]);

    expect(fetchAccount).toHaveBeenCalledWith({
      accountAddress: account.address,
      scope,
    });
    expect(synchronizeTransactions).toHaveBeenCalledWith(
      [{ keyringAccount: account, onChainAccount }],
      scope,
    );
  });

  it('continues when transaction synchronization fails', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-txn-fail');
    const onChainAccount = mockOnChainAccount(account);
    fetchAccount.mockResolvedValue(onChainAccount);
    synchronizeTransactions.mockRejectedValue(new Error('txn sync failed'));

    expect(await service.synchronize([account], { scope })).toBeUndefined();

    expect(synchronizeTransactions).toHaveBeenCalledWith(
      [{ keyringAccount: account, onChainAccount }],
      scope,
    );
  });

  it('skips synchronize when the same accounts are already syncing', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-mutex-skip');
    const onChainAccount = mockOnChainAccount(account);

    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });
    let signalEntered!: () => void;
    const enteredFirstSync = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });

    fetchAccount.mockImplementation(() => {
      signalEntered();
      return firstSyncGate.then(() => onChainAccount);
    });

    const firstSync = service.synchronize([account], { scope });
    await enteredFirstSync;

    await service.synchronize([account], { scope });

    expect(fetchAccount).toHaveBeenCalledTimes(1);
    expect(synchronizeTransactions).not.toHaveBeenCalled();
    expect(vi.mocked(scheduleBackgroundEvent)).not.toHaveBeenCalled();

    releaseFirstSync();
    await firstSync;

    expect(synchronizeTransactions).toHaveBeenCalledTimes(1);
  });

  it('schedules a delayed sync when other accounts are already syncing', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const firstAccount = mockAccount(
      'account-busy-1',
      'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    );
    const secondAccount = mockAccount(
      'account-busy-2',
      'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
    );
    const firstOnChainAccount = mockOnChainAccount(firstAccount);

    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });
    let signalEntered!: () => void;
    const enteredFirstSync = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });

    fetchAccount.mockImplementation(() => {
      signalEntered();
      return firstSyncGate.then(() => firstOnChainAccount);
    });

    const firstSync = service.synchronize([firstAccount], { scope });
    await enteredFirstSync;

    await service.synchronize([secondAccount], { scope });

    expect(fetchAccount).toHaveBeenCalledTimes(1);
    expect(synchronizeTransactions).not.toHaveBeenCalled();
    expect(vi.mocked(scheduleBackgroundEvent)).toHaveBeenCalledWith({
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: { accountIds: [secondAccount.id] },
      duration: Duration.TwoSeconds,
    });

    releaseFirstSync();
    await firstSync;

    expect(synchronizeTransactions).toHaveBeenCalledTimes(1);
  });

  it('schedules only accounts that are not already syncing', async () => {
    const { service, fetchAccount } = setup();
    const firstAccount = mockAccount(
      'account-partial-1',
      'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
    );
    const secondAccount = mockAccount(
      'account-partial-2',
      'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
    );
    const firstOnChainAccount = mockOnChainAccount(firstAccount);

    let releaseFirstSync!: () => void;
    const firstSyncGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });
    let signalEntered!: () => void;
    const enteredFirstSync = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });

    fetchAccount.mockImplementation(() => {
      signalEntered();
      return firstSyncGate.then(() => firstOnChainAccount);
    });

    const firstSync = service.synchronize([firstAccount], { scope });
    await enteredFirstSync;

    await service.synchronize([firstAccount, secondAccount], { scope });

    expect(vi.mocked(scheduleBackgroundEvent)).toHaveBeenCalledWith({
      method: BackgroundEventMethod.SynchronizeAccounts,
      params: { accountIds: [secondAccount.id] },
      duration: Duration.TwoSeconds,
    });

    releaseFirstSync();
    await firstSync;
  });

  it('allows synchronize after the previous run finishes', async () => {
    const { service, fetchAccount, synchronizeTransactions } = setup();
    const account = mockAccount('account-sequential');
    const onChainAccount = mockOnChainAccount(account);
    fetchAccount.mockResolvedValue(onChainAccount);

    await service.synchronize([account], { scope });
    await service.synchronize([account], { scope });

    expect(synchronizeTransactions).toHaveBeenCalledTimes(2);
    expect(synchronizeTransactions).toHaveBeenNthCalledWith(
      2,
      [{ keyringAccount: account, onChainAccount }],
      scope,
    );
    expect(vi.mocked(scheduleBackgroundEvent)).not.toHaveBeenCalled();
  });

  it('delegates asset synchronization to AssetMetadataService', async () => {
    const { service, synchronizeAssets } = setup();

    await service.synchronizeAssets(scope);

    expect(synchronizeAssets).toHaveBeenCalledWith(scope);
  });

  it('logs and does not throw when asset synchronization fails', async () => {
    const { service, synchronizeAssets } = setup();
    synchronizeAssets.mockRejectedValue(new Error('token api down'));

    expect(await service.synchronizeAssets(scope)).toBeUndefined();
    expect(synchronizeAssets).toHaveBeenCalledWith(scope);
  });
});
