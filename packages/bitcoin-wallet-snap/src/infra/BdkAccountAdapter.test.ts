import type {
  Address,
  AddressInfo,
  Amount,
  Balance,
  ChangeSet,
  DescriptorPair,
  FeeRate,
  FullScanRequest,
  KeychainKind,
  LocalOutput,
  Network,
  OutPoint,
  Psbt,
  ScriptBuf,
  SentAndReceived,
  SpkIndexed,
  SyncRequest,
  Transaction,
  TxBuilder,
  Txid,
  Update,
  WalletTx,
} from '@metamask/bitcoindevkit';
import * as BitcoinDevKit from '@metamask/bitcoindevkit';
import { SignOptions, Wallet } from '@metamask/bitcoindevkit';
import { mock } from 'vitest-mock-extended';

import { AccountCapability, ValidationError, WalletError } from '../entities';
import { BdkAccountAdapter } from './BdkAccountAdapter';
import { BdkTxBuilderAdapter } from './BdkTxBuilderAdapter';

describe('BdkAccountAdapter', () => {
  const mockWallet = mock<Wallet>();
  const mockId = 'test-id';
  const mockDerivationPath = ['m', "84'", "0'", "0'"];
  const mockDescriptors = mock<DescriptorPair>({
    external: 'ext-desc',
    internal: 'int-desc',
  });
  const mockChangeSet = mock<ChangeSet>();
  const mockNetwork: Network = 'bitcoin';

  beforeEach(() => {
    vi.spyOn(Wallet, 'create').mockReturnValue(mockWallet);
    vi.spyOn(Wallet, 'load').mockReturnValue(mockWallet);
  });

  describe('WebAssembly availability guard', () => {
    let originalWebAssembly: typeof WebAssembly;

    beforeEach(() => {
      originalWebAssembly = globalThis.WebAssembly;
    });

    afterEach(() => {
      Object.defineProperty(globalThis, 'WebAssembly', {
        configurable: true,
        value: originalWebAssembly,
        writable: true,
      });
    });

    /** Simulates an environment where WebAssembly is unavailable (e.g., iOS Lockdown Mode). */
    function disableWebAssembly(): void {
      Object.defineProperty(globalThis, 'WebAssembly', {
        configurable: true,
        value: undefined,
        writable: true,
      });
    }

    describe('create', () => {
      it('throws WalletError when WebAssembly is unavailable', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.create(
            mockId,
            mockDerivationPath,
            mockDescriptors,
            mockNetwork,
          ),
        ).toThrow(WalletError);
      });

      it('error message mentions iOS Lockdown Mode', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.create(
            mockId,
            mockDerivationPath,
            mockDescriptors,
            mockNetwork,
          ),
        ).toThrow(/Lockdown Mode/u);
      });

      it('does not call Wallet.create when WebAssembly is unavailable', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.create(
            mockId,
            mockDerivationPath,
            mockDescriptors,
            mockNetwork,
          ),
        ).toThrow(WalletError);
        expect(Wallet.create).not.toHaveBeenCalled();
      });

      it('calls Wallet.create when WebAssembly is available', () => {
        BdkAccountAdapter.create(
          mockId,
          mockDerivationPath,
          mockDescriptors,
          mockNetwork,
        );

        expect(Wallet.create).toHaveBeenCalledWith(
          mockNetwork,
          mockDescriptors.external,
          mockDescriptors.internal,
        );
      });

      it('returns a BdkAccountAdapter instance when WebAssembly is available', () => {
        const result = BdkAccountAdapter.create(
          mockId,
          mockDerivationPath,
          mockDescriptors,
          mockNetwork,
        );

        expect(result).toBeInstanceOf(BdkAccountAdapter);
      });
    });

    describe('load', () => {
      it('throws WalletError when WebAssembly is unavailable', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.load(mockId, mockDerivationPath, mockChangeSet),
        ).toThrow(WalletError);
      });

      it('error message mentions iOS Lockdown Mode', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.load(mockId, mockDerivationPath, mockChangeSet),
        ).toThrow(/Lockdown Mode/u);
      });

      it('does not call Wallet.load when WebAssembly is unavailable', () => {
        disableWebAssembly();

        expect(() =>
          BdkAccountAdapter.load(mockId, mockDerivationPath, mockChangeSet),
        ).toThrow(WalletError);
        expect(Wallet.load).not.toHaveBeenCalled();
      });

      it('calls Wallet.load without descriptors', () => {
        BdkAccountAdapter.load(mockId, mockDerivationPath, mockChangeSet);

        expect(Wallet.load).toHaveBeenCalledWith(mockChangeSet);
      });

      it('calls Wallet.load with descriptors', () => {
        BdkAccountAdapter.load(
          mockId,
          mockDerivationPath,
          mockChangeSet,
          mockDescriptors,
        );

        expect(Wallet.load).toHaveBeenCalledWith(
          mockChangeSet,
          mockDescriptors.external,
          mockDescriptors.internal,
        );
      });

      it('returns a BdkAccountAdapter instance when WebAssembly is available', () => {
        const result = BdkAccountAdapter.load(
          mockId,
          mockDerivationPath,
          mockChangeSet,
        );

        expect(result).toBeInstanceOf(BdkAccountAdapter);
      });
    });
  });

  const mockScript = mock<ScriptBuf>();

  const indexed = (keychain: KeychainKind, index: number): SpkIndexed =>
    mock<SpkIndexed>({ 0: keychain, 1: index });

  const adapter = (): BdkAccountAdapter =>
    BdkAccountAdapter.create(
      mockId,
      mockDerivationPath,
      mockDescriptors,
      mockNetwork,
    );

  describe('isChange', () => {
    it('returns true when the script belongs to the internal keychain', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('internal', 3));

      expect(adapter().isChange(mockScript)).toBe(true);
    });

    it('returns false when the script belongs to the external keychain', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('external', 0));

      expect(adapter().isChange(mockScript)).toBe(false);
    });

    it('returns false when the script is not ours', () => {
      mockWallet.derivation_of_spk.mockReturnValue(undefined);

      expect(adapter().isChange(mockScript)).toBe(false);
    });
  });

  describe('revealToScript', () => {
    it('returns false and reveals nothing when the script is not ours', () => {
      mockWallet.derivation_of_spk.mockReturnValue(undefined);

      expect(adapter().revealToScript(mockScript)).toBe(false);
      expect(mockWallet.reveal_addresses_to).not.toHaveBeenCalled();
    });

    it('returns false and reveals nothing when the index is already revealed', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('internal', 4));
      mockWallet.derivation_index.mockReturnValue(4);

      expect(adapter().revealToScript(mockScript)).toBe(false);
      expect(mockWallet.reveal_addresses_to).not.toHaveBeenCalled();
    });

    it('reveals up to the index when the script lies beyond the revealed set', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('internal', 7));
      mockWallet.derivation_index.mockReturnValue(4);
      mockWallet.reveal_addresses_to.mockReturnValue([mock<AddressInfo>()]);

      expect(adapter().revealToScript(mockScript)).toBe(true);
      expect(mockWallet.reveal_addresses_to).toHaveBeenCalledWith(
        'internal',
        7,
      );
    });

    it('reveals when the keychain has no revealed index yet', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('external', 0));
      mockWallet.derivation_index.mockReturnValue(undefined);
      mockWallet.reveal_addresses_to.mockReturnValue([mock<AddressInfo>()]);

      expect(adapter().revealToScript(mockScript)).toBe(true);
      expect(mockWallet.reveal_addresses_to).toHaveBeenCalledWith(
        'external',
        0,
      );
    });

    it('returns false when the reveal produces no new addresses', () => {
      mockWallet.derivation_of_spk.mockReturnValue(indexed('external', 7));
      mockWallet.derivation_index.mockReturnValue(4);
      mockWallet.reveal_addresses_to.mockReturnValue([]);

      expect(adapter().revealToScript(mockScript)).toBe(false);
    });
  });

  describe('wallet-backed behavior', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    const accountWith = (wallet: Wallet): BdkAccountAdapter =>
      new BdkAccountAdapter(mockId, mockDerivationPath, wallet);

    describe('metadata', () => {
      it('exposes the id and derivation path', () => {
        const account = accountWith(mock<Wallet>());

        expect(account.id).toBe(mockId);
        expect(account.derivationPath).toBe(mockDerivationPath);
      });

      it('derives the entropy source from the first path segment', () => {
        expect(accountWith(mock<Wallet>()).entropySource).toBe('m');
      });

      it.each([
        ["0'", 0],
        ["1'", 1],
        ['2', 2],
        ["12'", 12],
      ])('parses the account index from %s', (segment, expected) => {
        const account = new BdkAccountAdapter(
          mockId,
          ['m', "84'", "0'", segment],
          mock<Wallet>(),
        );

        expect(account.accountIndex).toBe(expected);
      });

      it('advertises every account capability', () => {
        expect(accountWith(mock<Wallet>()).capabilities).toStrictEqual(
          Object.values(AccountCapability),
        );
      });
    });

    describe('wallet getters', () => {
      it('returns the wallet balance', () => {
        const balance = mock<Balance>();
        const wallet = mock<Wallet>();
        Object.defineProperty(wallet, 'balance', {
          configurable: true,
          value: balance,
        });

        expect(accountWith(wallet).balance).toBe(balance);
      });

      it('returns the wallet network', () => {
        const account = accountWith(mock<Wallet>({ network: 'testnet' }));

        expect(account.network).toBe('testnet');
      });

      it('returns the external public descriptor', () => {
        const wallet = mock<Wallet>();
        wallet.public_descriptor.mockReturnValue('public-descriptor');

        expect(accountWith(wallet).publicDescriptor).toBe('public-descriptor');
        expect(wallet.public_descriptor).toHaveBeenCalledWith('external');
      });

      it('returns the address at index 0 as the public address', () => {
        const address = mock<Address>();
        const addressInfo = mock<AddressInfo>({ address_type: 'p2wpkh' });
        Object.defineProperty(addressInfo, 'address', {
          configurable: true,
          value: address,
        });
        const wallet = mock<Wallet>();
        wallet.peek_address.mockReturnValue(addressInfo);

        expect(accountWith(wallet).publicAddress).toBe(address);
        expect(wallet.peek_address).toHaveBeenCalledWith('external', 0);
      });

      it('returns the address type of the address at index 0', () => {
        const wallet = mock<Wallet>();
        wallet.peek_address.mockReturnValue(
          mock<AddressInfo>({ address_type: 'p2tr' }),
        );

        expect(accountWith(wallet).addressType).toBe('p2tr');
      });

      it('throws a WalletError when the address type is unknown', () => {
        const wallet = mock<Wallet>();
        wallet.peek_address.mockReturnValue(
          mock<AddressInfo>({ address_type: undefined }),
        );

        expect(() => accountWith(wallet).addressType).toThrow(WalletError);
        expect(() => accountWith(wallet).addressType).toThrow(
          'unknown, non-standard or related to the future witness version.',
        );
      });

      it('peeks an external address at the requested index', () => {
        const addressInfo = mock<AddressInfo>();
        const wallet = mock<Wallet>();
        wallet.peek_address.mockReturnValue(addressInfo);

        expect(accountWith(wallet).peekAddress(4)).toBe(addressInfo);
        expect(wallet.peek_address).toHaveBeenCalledWith('external', 4);
      });

      it('returns the next unused external address', () => {
        const addressInfo = mock<AddressInfo>();
        const wallet = mock<Wallet>();
        wallet.next_unused_address.mockReturnValue(addressInfo);

        expect(accountWith(wallet).nextUnusedAddress()).toBe(addressInfo);
        expect(wallet.next_unused_address).toHaveBeenCalledWith('external');
      });

      it('reveals the next external address', () => {
        const addressInfo = mock<AddressInfo>();
        const wallet = mock<Wallet>();
        wallet.reveal_next_address.mockReturnValue(addressInfo);

        expect(accountWith(wallet).revealNextAddress()).toBe(addressInfo);
        expect(wallet.reveal_next_address).toHaveBeenCalledWith('external');
      });
    });

    describe('scans and updates', () => {
      it('starts a full scan', () => {
        const request = mock<FullScanRequest>();
        const wallet = mock<Wallet>();
        wallet.start_full_scan.mockReturnValue(request);

        expect(accountWith(wallet).startFullScan()).toBe(request);
      });

      it('starts a sync with revealed scripts', () => {
        const request = mock<SyncRequest>();
        const wallet = mock<Wallet>();
        wallet.start_sync_with_revealed_spks.mockReturnValue(request);

        expect(accountWith(wallet).startSync()).toBe(request);
      });

      it('applies an update to the wallet', () => {
        const update = mock<Update>();
        const wallet = mock<Wallet>();

        accountWith(wallet).applyUpdate(update);

        expect(wallet.apply_update).toHaveBeenCalledWith(update);
      });
    });

    describe('staged change sets', () => {
      it('reports no staged change set when the wallet has none', () => {
        const wallet = mock<Wallet>();
        wallet.take_staged.mockReturnValue(undefined);

        expect(accountWith(wallet).hasStaged()).toBe(false);
      });

      it('reports a staged change set without consuming it', () => {
        const changeSet = mock<ChangeSet>();
        const wallet = mock<Wallet>();
        wallet.take_staged.mockReturnValue(changeSet);

        const account = accountWith(wallet);

        expect(account.hasStaged()).toBe(true);
        expect(account.hasStaged()).toBe(true);
        expect(wallet.take_staged).toHaveBeenCalledTimes(2);
      });

      it('merges consecutive staged change sets', () => {
        const first = mock<ChangeSet>();
        const second = mock<ChangeSet>();
        const wallet = mock<Wallet>();
        wallet.take_staged
          .mockReturnValueOnce(first)
          .mockReturnValueOnce(second);

        const account = accountWith(wallet);

        expect(account.hasStaged()).toBe(true);
        expect(account.hasStaged()).toBe(true);
        expect(second.merge).toHaveBeenCalledWith(first);
      });

      it('returns and clears the staged change set', () => {
        const changeSet = mock<ChangeSet>();
        const wallet = mock<Wallet>();
        wallet.take_staged
          .mockReturnValueOnce(changeSet)
          .mockReturnValue(undefined);

        const account = accountWith(wallet);

        expect(account.takeStaged()).toBe(changeSet);
        expect(account.hasStaged()).toBe(false);
      });

      it('returns the accumulated change set when the wallet has none new', () => {
        const changeSet = mock<ChangeSet>();
        const wallet = mock<Wallet>();
        wallet.take_staged
          .mockReturnValueOnce(changeSet)
          .mockReturnValue(undefined);

        const account = accountWith(wallet);

        expect(account.hasStaged()).toBe(true);
        expect(account.takeStaged()).toBe(changeSet);
      });
    });

    describe('buildTx', () => {
      it('builds a transaction builder bound to the wallet network', () => {
        const wallet = mock<Wallet>({ network: 'bitcoin' });
        wallet.build_tx.mockReturnValue(mock<TxBuilder>());

        expect(accountWith(wallet).buildTx()).toBeInstanceOf(
          BdkTxBuilderAdapter,
        );
      });
    });

    describe('sign', () => {
      it('returns the PSBT when signing finalizes it', () => {
        const psbt = mock<Psbt>({ toString: () => 'psbt-string' });
        const wallet = mock<Wallet>();
        wallet.sign.mockReturnValue(true);

        expect(accountWith(wallet).sign(psbt)).toBe(psbt);
        expect(wallet.sign).toHaveBeenCalledWith(psbt, expect.any(SignOptions));
      });

      it('throws a WalletError when the PSBT is not finalized', () => {
        const psbt = mock<Psbt>({ toString: () => 'psbt-string' });
        const wallet = mock<Wallet>();
        wallet.sign.mockReturnValue(false);

        let caught: unknown;
        try {
          accountWith(wallet).sign(psbt);
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(WalletError);
        expect(caught).toMatchObject({
          message: 'failed to sign PSBT',
          data: { psbt: 'psbt-string', id: mockId },
        });
        expect((caught as WalletError).cause).toMatchObject({
          message: 'PSBT not finalized',
        });
      });

      it('wraps signing failures in a WalletError', () => {
        const psbt = mock<Psbt>({ toString: () => 'psbt-string' });
        const cause = new Error('signing failed');
        const wallet = mock<Wallet>();
        wallet.sign.mockImplementation(() => {
          throw cause;
        });

        expect(() => accountWith(wallet).sign(psbt)).toThrow(WalletError);
        expect(() => accountWith(wallet).sign(psbt)).toThrow(
          'failed to sign PSBT',
        );
      });
    });

    describe('extractTransaction', () => {
      it('extracts the transaction without a fee rate limit', () => {
        const transaction = mock<Transaction>();
        const psbt = mock<Psbt>();
        psbt.extract_tx.mockReturnValue(transaction);

        expect(accountWith(mock<Wallet>()).extractTransaction(psbt)).toBe(
          transaction,
        );
        expect(psbt.extract_tx_with_fee_rate_limit).not.toHaveBeenCalled();
      });

      it('extracts the transaction with a fee rate limit', () => {
        const transaction = mock<Transaction>();
        const psbt = mock<Psbt>();
        psbt.extract_tx_with_fee_rate_limit.mockReturnValue(transaction);
        const bdkFeeRate = mock<FeeRate>();
        const feeRateSpy = vi
          .spyOn(BitcoinDevKit, 'FeeRate')
          .mockImplementation(function () {
            return bdkFeeRate;
          });

        expect(accountWith(mock<Wallet>()).extractTransaction(psbt, 5.9)).toBe(
          transaction,
        );
        expect(feeRateSpy).toHaveBeenCalledWith(5n);
      });

      it('wraps extraction failures in a ValidationError', () => {
        const psbt = mock<Psbt>();
        psbt.extract_tx.mockImplementation(() => {
          throw new Error('extraction failed');
        });

        let caught: unknown;
        try {
          accountWith(mock<Wallet>()).extractTransaction(psbt);
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(ValidationError);
        expect(caught).toMatchObject({
          message: 'failed to extract transaction from PSBT',
          data: { id: mockId },
        });
      });
    });

    describe('getUtxo', () => {
      it('returns the UTXO for a valid outpoint', () => {
        const outpoint = mock<OutPoint>();
        const utxo = mock<LocalOutput>();
        const wallet = mock<Wallet>();
        wallet.get_utxo.mockReturnValue(utxo);
        const fromStringSpy = vi
          .spyOn(BitcoinDevKit.OutPoint, 'from_string')
          .mockReturnValue(outpoint);

        expect(accountWith(wallet).getUtxo('txid:0')).toBe(utxo);
        expect(fromStringSpy).toHaveBeenCalledWith('txid:0');
        expect(wallet.get_utxo).toHaveBeenCalledWith(outpoint);
      });

      it('wraps an invalid outpoint in a ValidationError', () => {
        vi.spyOn(BitcoinDevKit.OutPoint, 'from_string').mockImplementation(
          () => {
            throw new Error('invalid outpoint');
          },
        );

        let caught: unknown;
        try {
          accountWith(mock<Wallet>()).getUtxo('not-an-outpoint');
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(ValidationError);
        expect(caught).toMatchObject({
          message: 'Invalid outpoint',
          data: { id: mockId },
        });
      });
    });

    describe('wallet queries', () => {
      it('lists unspent outputs', () => {
        const outputs = [mock<LocalOutput>()];
        const wallet = mock<Wallet>();
        wallet.list_unspent.mockReturnValue(outputs);

        expect(accountWith(wallet).listUnspent()).toBe(outputs);
      });

      it('lists wallet transactions', () => {
        const transactions = [mock<WalletTx>()];
        const wallet = mock<Wallet>();
        wallet.transactions.mockReturnValue(transactions);

        expect(accountWith(wallet).listTransactions()).toBe(transactions);
      });

      it('gets a transaction by txid', () => {
        const txid = mock<Txid>();
        const walletTx = mock<WalletTx>();
        const wallet = mock<Wallet>();
        wallet.get_tx.mockReturnValue(walletTx);
        const fromStringSpy = vi
          .spyOn(BitcoinDevKit.Txid, 'from_string')
          .mockReturnValue(txid);

        expect(accountWith(wallet).getTransaction('txid')).toBe(walletTx);
        expect(fromStringSpy).toHaveBeenCalledWith('txid');
        expect(wallet.get_tx).toHaveBeenCalledWith(txid);
      });

      it('calculates the fee on a clone of the transaction', () => {
        const clone = mock<Transaction>();
        const transaction = mock<Transaction>();
        transaction.clone.mockReturnValue(clone);
        const amount = mock<Amount>();
        const wallet = mock<Wallet>();
        wallet.calculate_fee.mockReturnValue(amount);

        expect(accountWith(wallet).calculateFee(transaction)).toBe(amount);
        expect(wallet.calculate_fee).toHaveBeenCalledWith(clone);
      });

      it('reports whether a script belongs to the wallet', () => {
        const wallet = mock<Wallet>();
        wallet.is_mine.mockReturnValue(true);

        expect(accountWith(wallet).isMine(mockScript)).toBe(true);
        expect(wallet.is_mine).toHaveBeenCalledWith(mockScript);
      });

      it('computes sent and received amounts on a clone of the transaction', () => {
        const clone = mock<Transaction>();
        const transaction = mock<Transaction>();
        transaction.clone.mockReturnValue(clone);
        const sent = mock<Amount>();
        const received = mock<Amount>();
        const sentAndReceived = mock<SentAndReceived>();
        sentAndReceived[0] = sent;
        sentAndReceived[1] = received;
        const wallet = mock<Wallet>();
        wallet.sent_and_received.mockReturnValue(sentAndReceived);

        expect(accountWith(wallet).sentAndReceived(transaction)).toStrictEqual([
          sent,
          received,
        ]);
        expect(wallet.sent_and_received).toHaveBeenCalledWith(clone);
      });
    });

    describe('applyUnconfirmedTx', () => {
      it('applies the transaction as an unconfirmed transaction', () => {
        const transaction = mock<Transaction>();
        const unconfirmedTx = mock<BitcoinDevKit.UnconfirmedTx>();
        const wallet = mock<Wallet>();
        const unconfirmedTxSpy = vi
          .spyOn(BitcoinDevKit, 'UnconfirmedTx')
          .mockImplementation(function () {
            return unconfirmedTx;
          });

        accountWith(wallet).applyUnconfirmedTx(transaction, 123);

        expect(unconfirmedTxSpy).toHaveBeenCalledWith(transaction, 123n);
        expect(wallet.apply_unconfirmed_txs).toHaveBeenCalledWith([
          unconfirmedTx,
        ]);
      });
    });
  });
});
