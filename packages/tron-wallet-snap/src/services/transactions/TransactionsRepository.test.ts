import type { Transaction } from '@metamask/keyring-api';
import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import type { IStateManager } from '@metamask/snap-networks-utils';
import type { Mocked } from 'vitest';

import { KnownCaip19Id, Network } from '../../constants';
import type { UnencryptedStateValue } from '../state/stateTypes';
import { TransactionsRepository } from './TransactionsRepository';

describe('TransactionsRepository', () => {
  let transactionsRepository: TransactionsRepository;
  let mockState: Mocked<IStateManager<UnencryptedStateValue>>;

  const mockAccountId = 'test-account-id';

  const createMockTransaction = (
    id: string,
    status: TransactionStatus,
  ): Transaction => ({
    id,
    type: TransactionType.Send,
    account: mockAccountId,
    chain: Network.Mainnet,
    status,
    timestamp: Math.floor(Date.now() / 1000),
    from: [
      {
        address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
        asset: {
          type: KnownCaip19Id.TrxMainnet,
          amount: '100',
          unit: 'TRX',
          fungible: true,
        },
      },
    ],
    to: [
      {
        address: 'TFDP1vFeSYPT6FUznL7zUjhg5X7p2AA8vw',
        asset: {
          type: KnownCaip19Id.TrxMainnet,
          amount: '100',
          unit: 'TRX',
          fungible: true,
        },
      },
    ],
    events: [{ status, timestamp: Math.floor(Date.now() / 1000) }],
    fees: [],
  });

  beforeEach(() => {
    mockState = {
      getKey: vi.fn(),
      setKey: vi.fn(),
      setKeyWith: vi.fn(),
      update: vi.fn(),
    } as unknown as Mocked<IStateManager<UnencryptedStateValue>>;

    transactionsRepository = new TransactionsRepository(mockState);
  });

  describe('getTransactionIdsByAccountId', () => {
    it('returns all transaction IDs for an account', async () => {
      const transactions = [
        createMockTransaction('tx1', TransactionStatus.Confirmed),
        createMockTransaction('tx2', TransactionStatus.Unconfirmed),
        createMockTransaction('tx3', TransactionStatus.Failed),
      ];
      mockState.getKey.mockResolvedValue(transactions);

      const result =
        await transactionsRepository.getTransactionIdsByAccountId(
          mockAccountId,
        );

      expect(result).toStrictEqual(new Set(['tx1', 'tx2', 'tx3']));
    });

    it('returns empty set when no transactions exist', async () => {
      mockState.getKey.mockResolvedValue(null);

      const result =
        await transactionsRepository.getTransactionIdsByAccountId(
          mockAccountId,
        );

      expect(result).toStrictEqual(new Set());
    });
  });

  describe('getConfirmedTransactionIds', () => {
    it('returns only confirmed and failed transaction IDs, excluding pending', async () => {
      const transactions = [
        createMockTransaction('confirmed-tx', TransactionStatus.Confirmed),
        createMockTransaction('pending-tx', TransactionStatus.Unconfirmed),
        createMockTransaction('failed-tx', TransactionStatus.Failed),
      ];
      mockState.getKey.mockResolvedValue(transactions);

      const result =
        await transactionsRepository.getConfirmedTransactionIds(mockAccountId);

      // Should include confirmed and failed, but NOT unconfirmed (pending)
      expect(result).toStrictEqual(new Set(['confirmed-tx', 'failed-tx']));
      expect(result.has('pending-tx')).toBe(false);
    });

    it('returns empty set when all transactions are pending', async () => {
      const transactions = [
        createMockTransaction('pending-tx-1', TransactionStatus.Unconfirmed),
        createMockTransaction('pending-tx-2', TransactionStatus.Unconfirmed),
      ];
      mockState.getKey.mockResolvedValue(transactions);

      const result =
        await transactionsRepository.getConfirmedTransactionIds(mockAccountId);

      expect(result).toStrictEqual(new Set());
    });

    it('returns empty set when no transactions exist', async () => {
      mockState.getKey.mockResolvedValue(null);

      const result =
        await transactionsRepository.getConfirmedTransactionIds(mockAccountId);

      expect(result).toStrictEqual(new Set());
    });

    it('returns all IDs when no transactions are pending', async () => {
      const transactions = [
        createMockTransaction('confirmed-tx-1', TransactionStatus.Confirmed),
        createMockTransaction('confirmed-tx-2', TransactionStatus.Confirmed),
        createMockTransaction('failed-tx', TransactionStatus.Failed),
      ];
      mockState.getKey.mockResolvedValue(transactions);

      const result =
        await transactionsRepository.getConfirmedTransactionIds(mockAccountId);

      expect(result).toStrictEqual(
        new Set(['confirmed-tx-1', 'confirmed-tx-2', 'failed-tx']),
      );
    });
  });

  describe('getAll', () => {
    it('flattens transactions across all accounts', async () => {
      const first = createMockTransaction('tx1', TransactionStatus.Confirmed);
      const second = createMockTransaction('tx2', TransactionStatus.Confirmed);
      mockState.getKey.mockResolvedValue({
        'account-1': [first],
        'account-2': [second],
      });

      const result = await transactionsRepository.getAll();

      expect(result).toStrictEqual([first, second]);
      expect(mockState.getKey).toHaveBeenCalledWith('transactions');
    });

    it('returns an empty array when no transactions are stored', async () => {
      mockState.getKey.mockResolvedValue(null);

      expect(await transactionsRepository.getAll()).toStrictEqual([]);
    });
  });

  describe('findByAccountId', () => {
    it('returns the transactions stored for the account', async () => {
      const transaction = createMockTransaction(
        'tx1',
        TransactionStatus.Confirmed,
      );
      mockState.getKey.mockResolvedValue([transaction]);

      const result =
        await transactionsRepository.findByAccountId(mockAccountId);

      expect(result).toStrictEqual([transaction]);
      expect(mockState.getKey).toHaveBeenCalledWith(
        `transactions.${mockAccountId}`,
      );
    });

    it('returns an empty array when the account has no transactions', async () => {
      mockState.getKey.mockResolvedValue(null);

      expect(
        await transactionsRepository.findByAccountId(mockAccountId),
      ).toStrictEqual([]);
    });
  });

  describe('save', () => {
    it('delegates to saveMany', async () => {
      const saveManySpy = vi
        .spyOn(transactionsRepository, 'saveMany')
        .mockResolvedValue();
      const transaction = createMockTransaction(
        'tx1',
        TransactionStatus.Confirmed,
      );

      await transactionsRepository.save(transaction);

      expect(saveManySpy).toHaveBeenCalledWith([transaction]);
    });
  });

  describe('saveMany', () => {
    it('adds transactions grouped by account', async () => {
      const first = createMockTransaction('tx1', TransactionStatus.Confirmed);
      const second = {
        ...createMockTransaction('tx2', TransactionStatus.Confirmed),
        account: 'other-account',
      };

      mockState.update.mockImplementation(
        async (
          updater: (state: UnencryptedStateValue) => UnencryptedStateValue,
        ) =>
          updater({
            transactions: {},
            keyringAccounts: {},
            mapInterfaceNameToId: {},
          }),
      );

      await transactionsRepository.saveMany([first, second]);

      const savedState = (await mockState.update.mock.results[0]
        ?.value) as UnencryptedStateValue;
      expect(savedState.transactions[mockAccountId]).toStrictEqual([first]);
      expect(savedState.transactions['other-account']).toStrictEqual([second]);
    });

    it('replaces an existing transaction with the same id and sorts newest first', async () => {
      const older = {
        ...createMockTransaction('tx-old', TransactionStatus.Unconfirmed),
        timestamp: 100,
      };
      const newer = {
        ...createMockTransaction('tx-new', TransactionStatus.Confirmed),
        timestamp: 300,
      };
      const replacement = {
        ...createMockTransaction('tx-old', TransactionStatus.Confirmed),
        timestamp: 200,
      };

      mockState.update.mockImplementation(
        async (
          updater: (state: UnencryptedStateValue) => UnencryptedStateValue,
        ) =>
          updater({
            transactions: { [mockAccountId]: [newer, older] },
            keyringAccounts: {},
            mapInterfaceNameToId: {},
          }),
      );

      await transactionsRepository.saveMany([replacement]);

      const savedState = (await mockState.update.mock.results[0]
        ?.value) as UnencryptedStateValue;
      expect(savedState.transactions[mockAccountId]).toStrictEqual([
        newer,
        replacement,
      ]);
    });
  });
});
