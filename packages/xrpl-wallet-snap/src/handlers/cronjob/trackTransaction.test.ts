import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import type { AnalyticsService } from '@metamask/snap-networks-utils';
import {
  DEFAULT_METAMASK_ORIGIN,
  Duration,
  scheduleBackgroundEvent,
} from '@metamask/snap-networks-utils';
import * as SnapNetworksUtils from '@metamask/snap-networks-utils';
import type { Mock } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import type {
  AccountService,
  XrplKeyringAccount,
} from '../../services/account';
import { generateXrplKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import {
  NetworkServiceException,
  TransactionNotFoundException,
} from '../../services/network';
import type { TransactionService } from '../../services/transaction';
import { Transaction } from '../../services/transaction';
import { trackError } from '../../utils';
import * as errorsUtils from '../../utils/errors';
import { logger } from '../../utils/logger';
import { BackgroundEventMethod } from './api';
import { SyncAccountsHandler } from './syncAccounts';
import { TrackTransactionHandler } from './trackTransaction';

describe('TrackTransactionHandler', () => {
  const txId =
    '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1';
  const scope = KnownCaip2ChainId.Mainnet;
  const accountId = '22222222-2222-4222-8222-222222222222';
  const senderAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const receiverAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
  const trackTransactionFinalized =
    vi.fn<AnalyticsService['trackTransactionFinalized']>();

  beforeEach(() => {
    vi.spyOn(SnapNetworksUtils, 'scheduleBackgroundEvent').mockResolvedValue(
      'scheduled',
    );
    vi.spyOn(SyncAccountsHandler, 'scheduleBackgroundEvent').mockResolvedValue(
      undefined,
    );
    vi.spyOn(errorsUtils, 'trackError').mockResolvedValue(undefined);
    vi.mocked(scheduleBackgroundEvent).mockClear();
    vi.mocked(scheduleBackgroundEvent).mockResolvedValue('scheduled');
    vi.mocked(trackError).mockClear();
    vi.mocked(trackError).mockResolvedValue(undefined);
    trackTransactionFinalized.mockClear();
    trackTransactionFinalized.mockResolvedValue(undefined);
  });

  function createNetworkTransaction(status: TransactionStatus): Transaction {
    return new Transaction(
      {
        TransactionType: 'Payment',
        Account: senderAddress,
        Destination: receiverAddress,
        Amount: '1000000',
        Fee: '12',
        Sequence: 1,
      },
      scope,
      { status },
    );
  }

  function setup(): {
    handler: TrackTransactionHandler;
    account: XrplKeyringAccount;
    receiverAccount: XrplKeyringAccount;
    findById: Mock<AccountService['findById']>;
    findByAddressAndScope: Mock<AccountService['findByAddressAndScope']>;
    fetchTransaction: Mock<TransactionService['fetchTransaction']>;
    hasPassedLastLedgerSequence: Mock<
      TransactionService['hasPassedLastLedgerSequence']
    >;
  } {
    const account = generateXrplKeyringAccount(
      accountId,
      senderAddress,
      'entropy-source-1',
      0,
    );
    const receiverAccount = generateXrplKeyringAccount(
      '33333333-3333-4333-8333-333333333333',
      receiverAddress,
      'entropy-source-2',
      1,
    );

    const findById = vi
      .fn<AccountService['findById']>()
      .mockResolvedValue(account);
    const findByAddressAndScope = vi
      .fn<AccountService['findByAddressAndScope']>()
      .mockResolvedValue(null);
    const fetchTransaction = vi.fn<TransactionService['fetchTransaction']>();
    const hasPassedLastLedgerSequence =
      vi.fn<TransactionService['hasPassedLastLedgerSequence']>();

    const handler = new TrackTransactionHandler({
      logger,
      transactionService: {
        fetchTransaction,
        hasPassedLastLedgerSequence,
      } as never,
      accountService: { findById, findByAddressAndScope } as never,
      analyticsService: { trackTransactionFinalized } as never,
    });

    return {
      handler,
      account,
      receiverAccount,
      findById,
      findByAddressAndScope,
      fetchTransaction,
      hasPassedLastLedgerSequence,
    };
  }

  it('schedules the first track event after five seconds', async () => {
    await TrackTransactionHandler.scheduleBackgroundEvent({
      txId,
      scope,
      accountIdsOrAddresses: [accountId],
    });

    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
      duration: Duration.FiveSeconds,
    });
  });

  it('fetches the transaction before scheduling account sync', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(fetchTransaction).toHaveBeenCalledWith(txId, scope);
  });

  it('schedules account sync when the transaction is confirmed', async () => {
    const { handler, account, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(trackTransactionFinalized).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionStatus: TransactionStatus.Confirmed,
    });
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledTimes(
      1,
    );
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
    expect(scheduleBackgroundEvent).not.toHaveBeenCalled();
  });

  it('reports the classification carried from submit time', async () => {
    const { handler, account, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        transactionType: TransactionType.Send,
      },
    });

    expect(trackTransactionFinalized).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionStatus: TransactionStatus.Confirmed,
      transactionType: TransactionType.Send,
    });
  });

  it('reschedules when the transaction is not found on the first attempt', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockRejectedValue(new TransactionNotFoundException(txId));

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
      },
      duration: Duration.TwoSeconds,
    });
  });

  it('carries the submit-time classification on the rescheduled job', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockRejectedValue(new TransactionNotFoundException(txId));

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        transactionType: TransactionType.Send,
      },
    });

    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
        transactionType: TransactionType.Send,
      },
      duration: Duration.TwoSeconds,
    });
  });

  it('tracks the error and stops when an unexpected error is thrown', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockRejectedValue(new Error('boom'));

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(vi.mocked(trackError)).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'boom' }),
    );
  });

  it('settles confirmed after reschedule then confirmed across cron runs', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction
      .mockRejectedValueOnce(new TransactionNotFoundException(txId))
      .mockResolvedValueOnce(
        createNetworkTransaction(TransactionStatus.Confirmed),
      );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(fetchTransaction).toHaveBeenCalledTimes(1);
    expect(scheduleBackgroundEvent).toHaveBeenCalledTimes(1);

    await handler.handle({
      jsonrpc: '2.0',
      id: 2,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
      },
    });

    expect(fetchTransaction).toHaveBeenCalledTimes(2);
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledTimes(
      1,
    );
  });

  it('finalizes as failed after max attempts when the transaction is still not found', async () => {
    const { handler, account, fetchTransaction } = setup();
    fetchTransaction.mockRejectedValue(new TransactionNotFoundException(txId));

    for (
      let attempt = 0;
      attempt <= AppConfig.transaction.trackTransactionMaxReschedules;
      attempt += 1
    ) {
      await handler.handle({
        jsonrpc: '2.0',
        id: attempt + 1,
        method: BackgroundEventMethod.TrackTransaction,
        params: {
          txId,
          scope,
          accountIdsOrAddresses: [accountId],
          attempt,
        },
      });
    }

    expect(fetchTransaction).toHaveBeenCalledTimes(
      AppConfig.transaction.trackTransactionMaxReschedules + 1,
    );
    expect(scheduleBackgroundEvent).toHaveBeenCalledTimes(
      AppConfig.transaction.trackTransactionMaxReschedules,
    );
    expect(trackTransactionFinalized).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionStatus: TransactionStatus.Failed,
    });
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
  });

  it('finalizes as failed when txnNotFound after LastLedgerSequence has passed', async () => {
    const { handler, account, fetchTransaction, hasPassedLastLedgerSequence } =
      setup();
    fetchTransaction.mockRejectedValue(new TransactionNotFoundException(txId));
    hasPassedLastLedgerSequence.mockResolvedValue(true);

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        lastLedgerSequence: 1000,
      },
    });

    expect(hasPassedLastLedgerSequence).toHaveBeenCalledWith(scope, 1000);
    expect(scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(trackTransactionFinalized).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionStatus: TransactionStatus.Failed,
    });
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
  });

  it('keeps retrying txnNotFound when LastLedgerSequence has not passed yet', async () => {
    const { handler, fetchTransaction, hasPassedLastLedgerSequence } = setup();
    fetchTransaction.mockRejectedValue(new TransactionNotFoundException(txId));
    hasPassedLastLedgerSequence.mockResolvedValue(false);

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        lastLedgerSequence: 1000,
      },
    });

    expect(hasPassedLastLedgerSequence).toHaveBeenCalledWith(scope, 1000);
    expect(trackTransactionFinalized).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
        lastLedgerSequence: 1000,
      },
      duration: Duration.TwoSeconds,
    });
  });

  it('reschedules when Batch outer is found but inner legs are still pending', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Submitted),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        lastLedgerSequence: 1020,
      },
    });

    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
        lastLedgerSequence: 1020,
      },
      duration: Duration.TwoSeconds,
    });
  });

  it('schedules account sync when the transaction failed', async () => {
    const { handler, account, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Failed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(trackTransactionFinalized).toHaveBeenCalledWith({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionStatus: TransactionStatus.Failed,
    });
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledTimes(
      1,
    );
    expect(scheduleBackgroundEvent).not.toHaveBeenCalled();
  });

  it('reschedules when the transaction status is not terminal', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Submitted),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).toHaveBeenCalledWith({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
        attempt: 1,
      },
      duration: Duration.TwoSeconds,
    });
  });

  it('reschedules when fetch throws NetworkServiceException', async () => {
    const { handler, fetchTransaction } = setup();
    fetchTransaction.mockRejectedValue(
      new NetworkServiceException('Failed to fetch transaction'),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
    expect(scheduleBackgroundEvent).toHaveBeenCalledTimes(1);
  });

  it('syncs the sender from accountIdsOrAddresses via findById', async () => {
    const { handler, account, findById, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(findById).toHaveBeenCalledWith(accountId);
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
  });

  it('does not synchronize when the sender account is not found', async () => {
    const { handler, findById, fetchTransaction } = setup();
    findById.mockResolvedValue(undefined);
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(trackTransactionFinalized).not.toHaveBeenCalled();
    expect(SyncAccountsHandler.scheduleBackgroundEvent).not.toHaveBeenCalled();
  });

  it('includes the receiver account when the address is provided and found', async () => {
    const {
      handler,
      account,
      receiverAccount,
      findByAddressAndScope,
      fetchTransaction,
    } = setup();
    findByAddressAndScope.mockResolvedValue(receiverAccount);
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId, receiverAddress],
      },
    });

    expect(findByAddressAndScope).toHaveBeenCalledWith(receiverAddress, scope);
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id, receiverAccount.id],
    });
  });

  it('syncs only the sender when the receiver address is not in the keyring', async () => {
    const { handler, account, findByAddressAndScope, fetchTransaction } =
      setup();
    findByAddressAndScope.mockResolvedValue(null);
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId, receiverAddress],
      },
    });

    expect(findByAddressAndScope).toHaveBeenCalledWith(receiverAddress, scope);
    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
  });

  it('still schedules sync when no separate keyring transaction row is read', async () => {
    const { handler, account, fetchTransaction } = setup();
    fetchTransaction.mockResolvedValue(
      createNetworkTransaction(TransactionStatus.Confirmed),
    );

    await handler.handle({
      jsonrpc: '2.0',
      id: 1,
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIdsOrAddresses: [accountId],
      },
    });

    expect(SyncAccountsHandler.scheduleBackgroundEvent).toHaveBeenCalledWith({
      accountIds: [account.id],
    });
  });
});
