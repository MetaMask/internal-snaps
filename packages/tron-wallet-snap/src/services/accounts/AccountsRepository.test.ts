import { TrxAccountType, TrxScope } from '@metamask/keyring-api';
import { InMemoryState } from '@metamask/snap-networks-utils';

import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import type { UnencryptedStateValue } from '../state/stateTypes';
import { AccountsRepository } from './AccountsRepository';

/**
 * Creates an empty in-memory state for repository tests.
 *
 * @param keyringAccounts - Initial keyring accounts keyed by account id.
 * @returns An in-memory state seeded with the provided accounts.
 */
function createEmptyState(
  keyringAccounts: Record<string, TronKeyringAccount> = {},
): InMemoryState<UnencryptedStateValue> {
  return new InMemoryState<UnencryptedStateValue>({
    keyringAccounts,
    transactions: {},
    mapInterfaceNameToId: {},
  });
}

/**
 * Builds a test keyring account with sensible defaults.
 *
 * @param overrides - Partial account fields to override defaults.
 * @returns A complete Tron keyring account for tests.
 */
function createTestAccount(
  overrides: Partial<TronKeyringAccount> = {},
): TronKeyringAccount {
  return {
    id: 'account-0',
    entropySource: 'test-entropy',
    derivationPath: "m/44'/195'/0'/0/0",
    index: 0,
    type: TrxAccountType.Eoa,
    address: 'TAddress0',
    scopes: [TrxScope.Mainnet, TrxScope.Nile, TrxScope.Shasta],
    options: {},
    methods: ['signMessage', 'signTransaction'],
    ...overrides,
  };
}

describe('AccountsRepository', () => {
  it('findByEntropySourceAndRange returns matching accounts sorted by index', async () => {
    const account0 = createTestAccount({ id: 'account-0', index: 0 });
    const account2 = createTestAccount({
      id: 'account-2',
      index: 2,
      derivationPath: "m/44'/195'/0'/0/2",
      address: 'TAddress2',
    });
    const otherEntropy = createTestAccount({
      id: 'other-entropy',
      entropySource: 'other-entropy',
      index: 1,
      derivationPath: "m/44'/195'/0'/0/1",
      address: 'TOtherEntropy',
    });
    const outOfRange = createTestAccount({
      id: 'out-of-range',
      index: 5,
      derivationPath: "m/44'/195'/0'/0/5",
      address: 'TOutOfRange',
    });
    const repository = new AccountsRepository(
      createEmptyState({
        [account0.id]: account0,
        [account2.id]: account2,
        [otherEntropy.id]: otherEntropy,
        [outOfRange.id]: outOfRange,
      }),
    );

    const result = await repository.findByEntropySourceAndRange(
      'test-entropy',
      {
        from: 0,
        to: 2,
      },
    );

    expect(result.map((account) => account.id)).toStrictEqual([
      'account-0',
      'account-2',
    ]);
  });

  it('findByIds matches account IDs case-insensitively', async () => {
    const account = createTestAccount({
      id: '123e4567-e89b-42d3-a456-426614174000',
    });
    const repository = new AccountsRepository(
      createEmptyState({ [account.id]: account }),
    );

    const accounts = await repository.findByIds([
      '123E4567-E89B-42D3-A456-426614174000',
    ]);

    expect(accounts).toStrictEqual([account]);
  });

  it('persists a new account through create', async () => {
    const repository = new AccountsRepository(createEmptyState());
    const account = createTestAccount({ id: 'new-account' });

    const result = await repository.create(account);

    expect(result).toStrictEqual(account);
    expect(await repository.getAll()).toStrictEqual([account]);
  });

  it('delete removes account state keys', async () => {
    const account = createTestAccount({ id: 'delete-me' });
    const state = createEmptyState({ [account.id]: account });
    await state.setKey(`assets.${account.id}`, []);
    await state.setKey(`transactions.${account.id}`, []);
    const repository = new AccountsRepository(state);

    await repository.delete(account.id);

    expect(await repository.getAll()).toStrictEqual([]);
    expect(await state.getKey(`assets.${account.id}`)).toBeUndefined();
    expect(await state.getKey(`transactions.${account.id}`)).toBeUndefined();
  });

  it('skips merge entries that conflict on entropy source and index', async () => {
    const existing = createTestAccount({ id: 'existing-0' });
    const repository = new AccountsRepository(
      createEmptyState({ [existing.id]: existing }),
    );

    await repository.mergeKeyringAccounts({
      'duplicate-index': {
        ...existing,
        id: 'duplicate-index',
      },
      'new-index': {
        ...existing,
        id: 'new-index',
        index: 1,
        derivationPath: "m/44'/195'/0'/0/1",
        address: 'TAddress1',
      },
    });

    const accounts = await repository.getAll();

    expect(accounts).toHaveLength(2);
    expect(accounts.map((account) => account.id).sort()).toStrictEqual([
      'existing-0',
      'new-index',
    ]);
  });

  it('returns the merged state and added accounts from mergeKeyringAccounts', async () => {
    const existing = createTestAccount({ id: 'existing-0' });
    const repository = new AccountsRepository(
      createEmptyState({ [existing.id]: existing }),
    );
    const newIndexAccount = createTestAccount({
      id: 'new-index',
      index: 1,
      derivationPath: "m/44'/195'/0'/0/1",
      address: 'TAddress1',
    });

    const result = await repository.mergeKeyringAccounts({
      'duplicate-index': {
        ...existing,
        id: 'duplicate-index',
      },
      [newIndexAccount.id]: newIndexAccount,
    });

    // The conflict loser is omitted from `added`; the winner is in `merged`.
    expect(Object.keys(result.added)).toStrictEqual(['new-index']);
    expect(result.merged).toStrictEqual({
      'existing-0': existing,
      'new-index': newIndexAccount,
    });
  });

  it('skips duplicate indices within the same merge batch', async () => {
    const base = createTestAccount({ id: 'first' });
    const repository = new AccountsRepository(createEmptyState());

    await repository.mergeKeyringAccounts({
      first: base,
      second: {
        ...base,
        id: 'second',
      },
    });

    const accounts = await repository.getAll();

    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.id).toBe('first');
  });

  it('returns the existing account when create races on the same index', async () => {
    const existing = createTestAccount({ id: 'existing-0' });
    const repository = new AccountsRepository(
      createEmptyState({ [existing.id]: existing }),
    );

    const result = await repository.create({
      ...existing,
      id: 'new-id',
    });

    expect(result.id).toBe('existing-0');
    expect(await repository.getAll()).toHaveLength(1);
  });

  it('findById returns the matching account or null', async () => {
    const account = createTestAccount({ id: 'find-me' });
    const repository = new AccountsRepository(
      createEmptyState({ [account.id]: account }),
    );

    expect(await repository.findById('find-me')).toStrictEqual(account);
    expect(await repository.findById('missing')).toBeNull();
  });

  it('findByAddress returns the matching account or null', async () => {
    const account = createTestAccount({ id: 'find-me', address: 'TAddress0' });
    const repository = new AccountsRepository(
      createEmptyState({ [account.id]: account }),
    );

    expect(await repository.findByAddress('TAddress0')).toStrictEqual(account);
    expect(await repository.findByAddress('TMissing')).toBeNull();
  });
});
