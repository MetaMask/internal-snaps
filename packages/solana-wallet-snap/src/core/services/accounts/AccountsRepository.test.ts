import { InMemoryState } from '@metamask/snap-networks-utils';

import {
  MOCK_SOLANA_KEYRING_ACCOUNT_0,
  MOCK_SOLANA_KEYRING_ACCOUNT_1,
} from '../../test/mocks/solana-keyring-accounts';
import type { UnencryptedStateValue } from '../state/stateTypes';
import { DEFAULT_UNENCRYPTED_STATE } from '../state/stateTypes';
import { AccountsRepository } from './AccountsRepository';

describe('AccountsRepository', () => {
  const createState = (): InMemoryState<UnencryptedStateValue> =>
    new InMemoryState({
      ...DEFAULT_UNENCRYPTED_STATE,
      keyringAccounts: {
        [MOCK_SOLANA_KEYRING_ACCOUNT_0.id]: MOCK_SOLANA_KEYRING_ACCOUNT_0,
      },
    });

  describe('getAll', () => {
    it('returns every stored account', async () => {
      const repository = new AccountsRepository(createState());

      expect(await repository.getAll()).toStrictEqual([
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      ]);
    });

    it('returns an empty list when no account is stored', async () => {
      const repository = new AccountsRepository(
        new InMemoryState(DEFAULT_UNENCRYPTED_STATE),
      );

      expect(await repository.getAll()).toStrictEqual([]);
    });
  });

  describe('findById', () => {
    it('returns the stored account', async () => {
      const repository = new AccountsRepository(createState());

      expect(await repository.findById(MOCK_SOLANA_KEYRING_ACCOUNT_0.id)).toBe(
        MOCK_SOLANA_KEYRING_ACCOUNT_0,
      );
    });

    it('returns null when the account does not exist', async () => {
      const repository = new AccountsRepository(createState());

      expect(await repository.findById('non-existent-id')).toBeNull();
    });
  });

  describe('findByAddress', () => {
    it('returns the account with the given address', async () => {
      const repository = new AccountsRepository(createState());

      expect(
        await repository.findByAddress(MOCK_SOLANA_KEYRING_ACCOUNT_0.address),
      ).toBe(MOCK_SOLANA_KEYRING_ACCOUNT_0);
    });

    it('returns null when the address does not match an account', async () => {
      const repository = new AccountsRepository(createState());

      expect(await repository.findByAddress('unknown-address')).toBeNull();
    });
  });

  describe('save', () => {
    it('stores the account under its id', async () => {
      const state = createState();
      const repository = new AccountsRepository(state);
      const account = {
        ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
        id: 'new-account-id',
      };

      await repository.save(account);

      expect(await state.getKey('keyringAccounts.new-account-id')).toBe(
        account,
      );
    });
  });

  describe('delete', () => {
    it('removes only the requested account from the state', async () => {
      const state = new InMemoryState({
        ...DEFAULT_UNENCRYPTED_STATE,
        keyringAccounts: {
          [MOCK_SOLANA_KEYRING_ACCOUNT_0.id]: MOCK_SOLANA_KEYRING_ACCOUNT_0,
          [MOCK_SOLANA_KEYRING_ACCOUNT_1.id]: MOCK_SOLANA_KEYRING_ACCOUNT_1,
        },
      });
      const repository = new AccountsRepository(state);

      await repository.delete(MOCK_SOLANA_KEYRING_ACCOUNT_0.id);

      expect(await state.getKey('keyringAccounts')).toStrictEqual({
        [MOCK_SOLANA_KEYRING_ACCOUNT_1.id]: MOCK_SOLANA_KEYRING_ACCOUNT_1,
      });
    });
  });

  describe('findByIds', () => {
    it('matches account IDs case-insensitively', async () => {
      const state = new InMemoryState({
        ...DEFAULT_UNENCRYPTED_STATE,
        keyringAccounts: {
          [MOCK_SOLANA_KEYRING_ACCOUNT_0.id]: MOCK_SOLANA_KEYRING_ACCOUNT_0,
        },
      });
      const repository = new AccountsRepository(state);

      const accounts = await repository.findByIds([
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id.toUpperCase(),
      ]);

      expect(accounts).toStrictEqual([MOCK_SOLANA_KEYRING_ACCOUNT_0]);
    });

    it('filters accounts that are not found', async () => {
      const state = new InMemoryState({
        ...DEFAULT_UNENCRYPTED_STATE,
        keyringAccounts: {
          [MOCK_SOLANA_KEYRING_ACCOUNT_0.id]: MOCK_SOLANA_KEYRING_ACCOUNT_0,
        },
      });
      const repository = new AccountsRepository(state);

      const accounts = await repository.findByIds([
        MOCK_SOLANA_KEYRING_ACCOUNT_0.id.toUpperCase(),
        'non-existent-id',
      ]);

      expect(accounts).toStrictEqual([MOCK_SOLANA_KEYRING_ACCOUNT_0]);
    });
  });
});
