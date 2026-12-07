import type { Transaction } from '@metamask/keyring-api';
import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import { assert } from '@metamask/utils';
import { address as asAddress } from '@solana/kit';

import { Network } from '../../../constants/solana';
import { MOCK_SOLANA_KEYRING_ACCOUNT_0 } from '../../../test/mocks/solana-keyring-accounts';
import { EXPECTED_SPAM_TRANSACTION_DATA } from '../../../test/mocks/transactions-data/spam';
import { EXPECTED_SPAM_TRANSACTION_DATA_2 } from '../../../test/mocks/transactions-data/spam-2';
import { tokenAddressToCaip19 } from '../../../utils/tokenAddressToCaip19';
import { mockLogger } from '../../__mocks__/logger';
import type { AssetsService } from '../../assets/AssetsService';
import type { TokenHelper } from '../../assets/TokenHelper';
import { TransactionMapper } from '../TransactionMapper';
import { isSpam } from './isSpam';

describe('isSpam', () => {
  const scope = Network.Mainnet;
  let transactionMapper: TransactionMapper;

  beforeEach(() => {
    const mockTokenHelper = {
      amountToUiAmountForMint: vi.fn().mockResolvedValue('1'),
    } as unknown as TokenHelper;

    const mockAssetsService = {
      getAssetsMetadata: vi.fn().mockResolvedValue({}),
    } as unknown as AssetsService;

    transactionMapper = new TransactionMapper(
      mockTokenHelper,
      mockAssetsService,
      mockLogger,
    );
  });

  it('returns true if the transaction is a spam transaction - #1', async () => {
    const account = {
      ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
      address: asAddress('DAXnAudMEqiD1sS1rFn4ds3pdybRYJd9J58PqCncVVqS'),
    };

    const transaction = await transactionMapper.mapRpcTransaction(
      EXPECTED_SPAM_TRANSACTION_DATA,
      account,
      scope,
    );

    if (!transaction) {
      throw new Error('Transaction is null');
    }

    const result = isSpam(transaction, account);

    expect(result).toBe(true);
  });

  it('returns true if the transaction is a spam transaction - #2', async () => {
    const account = {
      ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
      address: asAddress('FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6'),
    };

    const transaction = await transactionMapper.mapRpcTransaction(
      EXPECTED_SPAM_TRANSACTION_DATA_2,
      account,
      scope,
    );

    if (!transaction) {
      throw new Error('Transaction is null');
    }

    const result = isSpam(transaction, account);

    expect(result).toBe(true);
  });

  it('returns false for a completed outgoing transaction', async () => {
    const account = {
      ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
      address: asAddress('DAXnAudMEqiD1sS1rFn4ds3pdybRYJd9J58PqCncVVqS'),
    };

    const transaction = await transactionMapper.mapRpcTransaction(
      EXPECTED_SPAM_TRANSACTION_DATA,
      account,
      scope,
    );

    assert(transaction);

    const result = isSpam(
      {
        ...transaction,
        type: TransactionType.Send,
        status: TransactionStatus.Confirmed,
      },
      account,
    );

    expect(result).toBe(false);
  });
});

describe('isSpam for zero amount receives', () => {
  const scope = Network.Mainnet;
  const account = MOCK_SOLANA_KEYRING_ACCOUNT_0;
  const usdcAsset = {
    fungible: true as const,
    type: tokenAddressToCaip19(
      scope,
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    ),
    unit: 'USDC',
  };

  /**
   * Builds a transaction with the given type and received items.
   *
   * @param type - The transaction type.
   * @param to - The received items.
   * @returns The transaction.
   */
  const buildTransaction = (
    type: TransactionType,
    to: Transaction['to'],
  ): Transaction => ({
    id: 'signature',
    account: account.id,
    timestamp: 0,
    chain: scope,
    status: TransactionStatus.Confirmed,
    type,
    from: [],
    to,
    fees: [],
    events: [],
  });

  it('returns true for a receive of 0 tokens', () => {
    const transaction = buildTransaction(TransactionType.Receive, [
      {
        address: account.address,
        asset: { ...usdcAsset, amount: '0' },
      },
    ]);

    expect(isSpam(transaction, account)).toBe(true);
  });

  it('returns false for a receive of tokens', () => {
    const transaction = buildTransaction(TransactionType.Receive, [
      {
        address: account.address,
        asset: { ...usdcAsset, amount: '5' },
      },
    ]);

    expect(isSpam(transaction, account)).toBe(false);
  });

  it('returns false for a receive of 0 tokens to other addresses', () => {
    const transaction = buildTransaction(TransactionType.Receive, [
      {
        address: asAddress('BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe'),
        asset: { ...usdcAsset, amount: '0' },
      },
    ]);

    expect(isSpam(transaction, account)).toBe(false);
  });

  it('returns false for a send of 0 tokens', () => {
    const transaction = buildTransaction(TransactionType.Send, [
      {
        address: asAddress('BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe'),
        asset: { ...usdcAsset, amount: '0' },
      },
    ]);

    expect(isSpam(transaction, account)).toBe(false);
  });
});
