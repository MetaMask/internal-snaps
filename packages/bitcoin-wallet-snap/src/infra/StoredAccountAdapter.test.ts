import type {
  Address,
  Psbt,
  ScriptBuf,
  Transaction,
  Update,
} from '@metamask/bitcoindevkit';
import { Address as BdkAddress } from '@metamask/bitcoindevkit';
import { mock } from 'vitest-mock-extended';

import type { AccountMetadata, AccountState } from '../entities';
import { AccountCapability, WalletError } from '../entities';
import { StoredAccountAdapter } from './StoredAccountAdapter';

describe('StoredAccountAdapter', () => {
  const mockId = 'test-id';
  const mockScript = mock<ScriptBuf>();
  const mockMetadata: AccountMetadata = {
    address: 'bc1qcached...',
    addressType: 'p2wpkh',
    network: 'bitcoin',
    publicDescriptor: 'cached-public-descriptor',
  };
  const mockAccountState: AccountState & { metadata: AccountMetadata } = {
    derivationPath: ['entropy', "84'", "0'", "0'"],
    wallet: '{"mywallet":"data"}',
    inscriptions: [],
    metadata: mockMetadata,
  };

  const adapter = (): StoredAccountAdapter =>
    StoredAccountAdapter.load(mockId, mockAccountState);

  describe('canLoad', () => {
    it('returns true when the account carries metadata', () => {
      expect(StoredAccountAdapter.canLoad(mockAccountState)).toBe(true);
    });

    it('returns false when the account has no metadata', () => {
      const accountWithoutMetadata: AccountState = {
        derivationPath: mockAccountState.derivationPath,
        wallet: mockAccountState.wallet,
        inscriptions: [],
      };

      expect(StoredAccountAdapter.canLoad(accountWithoutMetadata)).toBe(false);
    });
  });

  describe('load', () => {
    it('returns a StoredAccountAdapter instance', () => {
      expect(adapter()).toBeInstanceOf(StoredAccountAdapter);
    });
  });

  describe('isChange', () => {
    it('throws a WalletError since stored metadata cannot inspect scripts', () => {
      expect(() => adapter().isChange(mockScript)).toThrow(WalletError);
    });

    it('names the account in the error data', () => {
      expect(() => adapter().isChange(mockScript)).toThrow(
        expect.objectContaining({ data: { id: mockId } }),
      );
    });
  });

  describe('isMine', () => {
    it('throws a WalletError since stored metadata cannot inspect scripts', () => {
      expect(() => adapter().isMine(mockScript)).toThrow(WalletError);
    });
  });

  describe('getters', () => {
    it('exposes the id and derivation path', () => {
      const storedAccount = adapter();

      expect(storedAccount.id).toBe(mockId);
      expect(storedAccount.derivationPath).toBe(
        mockAccountState.derivationPath,
      );
    });

    it('derives the entropy source from the first path segment', () => {
      expect(adapter().entropySource).toBe('entropy');
    });

    it.each([
      ["0'", 0],
      ["1'", 1],
      ['2', 2],
      ["12'", 12],
    ])('parses the account index from %s', (segment, expected) => {
      const storedAccount = StoredAccountAdapter.load(mockId, {
        ...mockAccountState,
        derivationPath: ['entropy', "84'", "0'", segment],
      });

      expect(storedAccount.accountIndex).toBe(expected);
    });

    it('exposes the stored metadata', () => {
      const storedAccount = adapter();

      expect(storedAccount.addressType).toBe(mockMetadata.addressType);
      expect(storedAccount.network).toBe(mockMetadata.network);
      expect(storedAccount.publicDescriptor).toBe(
        mockMetadata.publicDescriptor,
      );
    });

    it('parses the stored public address', () => {
      const mockAddress = mock<Address>();
      const fromStringSpy = vi
        .spyOn(BdkAddress, 'from_string')
        .mockReturnValue(mockAddress);

      expect(adapter().publicAddress).toBe(mockAddress);
      expect(fromStringSpy).toHaveBeenCalledWith(
        mockMetadata.address,
        mockMetadata.network,
      );
    });

    it('advertises every account capability', () => {
      expect(adapter().capabilities).toStrictEqual(
        Object.values(AccountCapability),
      );
    });

    it('reports that no change set is staged', () => {
      expect(adapter().hasStaged()).toBe(false);
    });
  });

  describe('unsupported wallet operations', () => {
    const calls: [string, (storedAccount: StoredAccountAdapter) => unknown][] =
      [
        ['balance', (storedAccount) => storedAccount.balance],
        ['peekAddress', (storedAccount) => storedAccount.peekAddress(0)],
        [
          'nextUnusedAddress',
          (storedAccount) => storedAccount.nextUnusedAddress(),
        ],
        [
          'revealNextAddress',
          (storedAccount) => storedAccount.revealNextAddress(),
        ],
        ['startFullScan', (storedAccount) => storedAccount.startFullScan()],
        ['startSync', (storedAccount) => storedAccount.startSync()],
        [
          'applyUpdate',
          (storedAccount) => storedAccount.applyUpdate(mock<Update>()),
        ],
        ['takeStaged', (storedAccount) => storedAccount.takeStaged()],
        ['buildTx', (storedAccount) => storedAccount.buildTx()],
        ['sign', (storedAccount) => storedAccount.sign(mock<Psbt>())],
        [
          'extractTransaction',
          (storedAccount) => storedAccount.extractTransaction(mock<Psbt>()),
        ],
        ['getUtxo', (storedAccount) => storedAccount.getUtxo('txid:0')],
        ['listUnspent', (storedAccount) => storedAccount.listUnspent()],
        [
          'listTransactions',
          (storedAccount) => storedAccount.listTransactions(),
        ],
        [
          'getTransaction',
          (storedAccount) => storedAccount.getTransaction('txid'),
        ],
        [
          'calculateFee',
          (storedAccount) => storedAccount.calculateFee(mock<Transaction>()),
        ],
        [
          'revealToScript',
          (storedAccount) => storedAccount.revealToScript(mockScript),
        ],
        [
          'sentAndReceived',
          (storedAccount) => storedAccount.sentAndReceived(mock<Transaction>()),
        ],
        [
          'applyUnconfirmedTx',
          (storedAccount) =>
            storedAccount.applyUnconfirmedTx(mock<Transaction>(), 123),
        ],
      ];

    it.each(calls)('throws a WalletError for %s', (_name, call) => {
      let caught: unknown;
      try {
        call(adapter());
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WalletError);
      expect(caught).toMatchObject({
        message:
          'Stored account metadata cannot be used for wallet operations; load the full account first.',
        data: { id: mockId },
      });
    });
  });
});
