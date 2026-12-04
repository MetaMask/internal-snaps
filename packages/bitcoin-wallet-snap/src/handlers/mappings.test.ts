import type {
  Transaction,
  TxOut,
  ScriptBuf,
  Amount,
  Txid,
  WalletTx,
  LocalOutput,
} from '@metamask/bitcoindevkit';
import { Address } from '@metamask/bitcoindevkit';
import {
  TransactionStatus,
  TransactionStruct,
  FeeType,
} from '@metamask/keyring-api';
import { assert } from '@metamask/superstruct';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import type { BitcoinAccount } from '../entities';
import { Caip19Asset } from './caip';
import {
  mapPsbtToTransaction,
  mapToTransaction,
  mapToTransactionFees,
  mapToUtxo,
} from './mappings';

/* eslint-disable @typescript-eslint/naming-convention */
describe('mapToTransactionFees', () => {
  it.each([
    [0n, '0'],
    [1n, '0.00000001'],
    [64n, '0.00000064'],
    [77n, '0.00000077'],
    [99n, '0.00000099'],
    [100n, '0.000001'],
    [100_000_000n, '1'],
    [123_456_789n, '1.23456789'],
    [18_446_744_073_709_551_615n, '184467440737.09551615'],
  ])('formats %s satoshis as the exact decimal %s', (satoshis, expected) => {
    const amount = mock<Amount>({
      to_sat: () => satoshis,
      to_btc: () => Number(satoshis) / 100_000_000,
    });

    expect(mapToTransactionFees(amount, 'bitcoin').asset.amount).toBe(expected);
  });
});

describe('mapPsbtToTransaction', () => {
  const ACCOUNT_ID = '724ac464-6572-4d9c-a8e2-4075c8846d65';
  const TIMESTAMP = 1234567890;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Address, 'from_script');
    vi.spyOn(Date, 'now').mockReturnValue(TIMESTAMP);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Creates a mock transaction with the specified txid and outputs.
   *
   * @param txid - The transaction ID as a string.
   * @param outputs - Array of transaction outputs.
   * @returns A mocked Transaction object.
   */
  function createMockTransaction(txid: string, outputs: TxOut[]) {
    const mockTxid = mock<Txid>();
    vi.spyOn(mockTxid, 'toString').mockReturnValue(txid);

    return mock<Transaction>({
      compute_txid: () => mockTxid,
      output: outputs,
    });
  }

  /**
   * Creates a mock transaction output with the specified amount.
   *
   * @param satoshis - The amount in satoshis.
   * @returns A mocked TxOut object.
   */
  function createMockOutput(satoshis: number) {
    const mockAmount = mock<Amount>();
    mockAmount.to_sat.mockReturnValue(BigInt(satoshis));
    mockAmount.to_btc.mockReturnValue(satoshis / 100_000_000);

    const mockScript = mock<ScriptBuf>();
    mockScript.is_op_return.mockReturnValue(false);

    return mock<TxOut>({
      script_pubkey: mockScript,
      value: mockAmount,
    });
  }

  /**
   * Creates a mock Bitcoin account.
   *
   * @param network - The network type ('bitcoin' or 'testnet').
   * @param feeSatoshis - The fee amount in satoshis.
   * @param addressType - The account's address type (script type).
   * @returns A mocked BitcoinAccount object.
   */
  function createMockAccount(
    network: 'bitcoin' | 'testnet' = 'bitcoin',
    feeSatoshis = 500,
    addressType: 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr' = 'p2wpkh',
  ) {
    const mockFeeAmount = mock<Amount>();
    mockFeeAmount.to_sat.mockReturnValue(BigInt(feeSatoshis));
    mockFeeAmount.to_btc.mockReturnValue(feeSatoshis / 100_000_000);

    const account = mock<BitcoinAccount>();
    account.id = ACCOUNT_ID;
    account.network = network;
    account.addressType = addressType;
    account.calculateFee.mockReturnValue(mockFeeAmount);
    account.isMine.mockReturnValue(false);
    account.isChange.mockReturnValue(false);

    return account;
  }

  it('maps a bitcoin transaction with single recipient', () => {
    const txId = 'abc123def456789';
    const account = createMockAccount();
    const output = createMockOutput(10000);
    const transaction = createMockTransaction(txId, [output]);

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
        }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    expect(result).toStrictEqual({
      type: 'send',
      id: txId,
      account: ACCOUNT_ID,
      chain: 'bip122:000000000019d6689c085ae165831e93', // Bitcoin mainnet CAIP-2
      status: TransactionStatus.Unconfirmed,
      timestamp: TIMESTAMP,
      events: [
        {
          status: TransactionStatus.Unconfirmed,
          timestamp: TIMESTAMP,
        },
      ],
      to: [
        {
          address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
          asset: {
            amount: '0.0001', // BTC amount, not sats
            fungible: true,
            unit: 'BTC',
            type: Caip19Asset.Bitcoin,
          },
        },
      ],
      from: [],
      fees: [
        {
          type: FeeType.Priority,
          asset: {
            amount: '0.000005', // BTC amount, not sats
            fungible: true,
            unit: 'BTC',
            type: Caip19Asset.Bitcoin,
          },
        },
      ],
      canBeMalleable: false,
    });
  });

  it('sets canBeMalleable=true for legacy P2PKH accounts', () => {
    const account = createMockAccount('bitcoin', 500, 'p2pkh');
    const output = createMockOutput(10000);
    const transaction = createMockTransaction('p2pkhtx', [output]);

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
        }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    expect(result.canBeMalleable).toBe(true);
  });

  it('sets canBeMalleable=false for BIP49 wrapped-segwit (p2sh) accounts', () => {
    // BIP49 sh(wpkh(...)) keeps signatures in witness, not scriptSig.
    const account = createMockAccount('bitcoin', 500, 'p2sh');
    const output = createMockOutput(10000);
    const transaction = createMockTransaction('p2shtx', [output]);

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy',
        }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    expect(result.canBeMalleable).toBe(false);
  });

  it('filters out change outputs owned by the account', () => {
    const account = createMockAccount();
    const changeOutput = createMockOutput(5000);
    const recipientOutput = createMockOutput(10000);
    const transaction = createMockTransaction('def456abc123', [
      changeOutput,
      recipientOutput,
    ]);

    // First output is change (internal keychain), second is recipient
    account.isChange
      .mockReturnValueOnce(true) // change output
      .mockReturnValueOnce(false); // recipient output

    // Only mock for the recipient since change output won't call Address.from_script
    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
        }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    // Should only include the recipient output
    expect(result.to).toHaveLength(1);
    expect(result.to[0]?.address).toBe(
      'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    );
    const asset = result.to[0]?.asset;
    expect(asset?.fungible).toBe(true);
    expect((asset as any).amount).toBe('0.0001');
  });

  it('keeps a self-send recipient output that is owned by the account', () => {
    const account = createMockAccount();
    // A self-send has two outputs we own: the recipient (external keychain)
    // and the change (internal keychain). Both are `isMine`, but only the
    // change must be filtered out.
    const recipientOutput = createMockOutput(5000);
    const changeOutput = createMockOutput(94719);
    const transaction = createMockTransaction('selfsend123', [
      recipientOutput,
      changeOutput,
    ]);

    account.isMine.mockReturnValue(true);
    account.isChange
      .mockReturnValueOnce(false) // recipient output (external)
      .mockReturnValueOnce(true); // change output (internal)

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1q0qr9ulgwv7hwp2xrhlkz0zs6eqxsm4kwnn757m',
        }) as unknown as Address,
    );

    const result = mapPsbtToTransaction(account, transaction);

    // The self-send recipient must survive, otherwise the activity row falls
    // back to "Sent / To Unknown" with no amount and no avatar.
    expect(result.to).toHaveLength(1);
    expect(result.to[0]?.address).toBe(
      'bc1q0qr9ulgwv7hwp2xrhlkz0zs6eqxsm4kwnn757m',
    );
    const asset = result.to[0]?.asset;
    expect(asset?.fungible).toBe(true);
    expect((asset as { amount?: string }).amount).toBe('0.00005');
  });

  it('uses testnet chain ID and tBTC unit for testnet', () => {
    const account = createMockAccount('testnet', 300); // 300 sats fee
    const output = createMockOutput(10000);
    const transaction = createMockTransaction('testnet123', [output]);

    // Mock Address.from_script for testnet address
    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () =>
            'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7',
        }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    expect(result.chain).toBe('bip122:000000000933ea01ad0ee984209779ba'); // Testnet CAIP-2

    const recipientAsset = result.to[0]?.asset;
    expect(recipientAsset?.fungible).toBe(true);
    expect((recipientAsset as any).unit).toBe('tBTC');
    expect((recipientAsset as any).type).toBe(Caip19Asset.Testnet);

    const feeAsset = result.fees[0]?.asset;
    expect(feeAsset?.fungible).toBe(true);
    expect((feeAsset as any).unit).toBe('tBTC');
    expect((feeAsset as any).type).toBe(Caip19Asset.Testnet);
    expect((feeAsset as any).amount).toBe('0.000003');
  });

  it('includes multiple recipients', () => {
    const account = createMockAccount();
    const output1 = createMockOutput(10000);
    const output2 = createMockOutput(20000);
    const output3 = createMockOutput(5000);
    const transaction = createMockTransaction('multi123', [
      output1,
      output2,
      output3,
    ]);

    vi.mocked(Address.from_script)
      .mockImplementationOnce(
        () => ({ toString: () => '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' }) as any,
      )
      .mockImplementationOnce(
        () =>
          ({
            toString: () => 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
          }) as any,
      )
      .mockImplementationOnce(
        () =>
          ({
            toString: () => 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
          }) as any,
      );

    const result = mapPsbtToTransaction(account, transaction);

    expect(result.to).toHaveLength(3);
    expect(result.to[0]?.address).toBe('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
    expect(result.to[1]?.address).toBe(
      'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    );
    expect(result.to[2]?.address).toBe(
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    );

    // Check amounts for each output
    const amounts = ['0.0001', '0.0002', '0.00005'];
    result.to.forEach((recipient, index) => {
      expect(recipient).toBeDefined();
      const asset = recipient?.asset;
      expect(asset?.fungible).toBe(true);
      expect((asset as any).amount).toBe(amounts[index]);
    });
  });

  it('handles transactions with no recipients (all change or empty)', () => {
    const account = createMockAccount();

    // Test empty outputs
    const emptyTx = createMockTransaction('empty123', []);
    const emptyResult = mapPsbtToTransaction(account, emptyTx);
    expect(emptyResult.to).toStrictEqual([]);

    // Test all outputs being change
    const changeOutput = createMockOutput(10000);
    const changeOnlyTx = createMockTransaction('change123', [changeOutput]);
    account.isChange.mockReturnValue(true);

    const changeOnlyResult = mapPsbtToTransaction(account, changeOnlyTx);
    expect(changeOnlyResult.to).toStrictEqual([]);
  });

  it('calculates and includes transaction fees', () => {
    const account = createMockAccount('bitcoin', 2500); // 2500 sats fee
    const output = createMockOutput(50000);
    const transaction = createMockTransaction('fee123', [output]);

    vi.mocked(Address.from_script).mockImplementationOnce(
      () => ({ toString: () => 'bc1qtest' }) as any,
    );

    const result = mapPsbtToTransaction(account, transaction);

    expect(account.calculateFee).toHaveBeenCalledWith(transaction);
    const feeAsset = result.fees[0]?.asset;
    expect(feeAsset?.fungible).toBe(true);
    expect((feeAsset as any).amount).toBe('0.000025'); // 2500 sats = 0.000025 BTC
  });
});

describe('mapToTransaction', () => {
  const ACCOUNT_ID = '724ac464-6572-4d9c-a8e2-4075c8846d65';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Address, 'from_script');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Creates a mock transaction with the specified txid and outputs.
   *
   * @param txid - The transaction ID as a string.
   * @param outputs - Array of transaction outputs.
   * @returns A mocked Transaction object.
   */
  function createMockTransaction(txid: string, outputs: TxOut[]): Transaction {
    const mockTxid = mock<Txid>();
    vi.spyOn(mockTxid, 'toString').mockReturnValue(txid);

    return mock<Transaction>({
      compute_txid: () => mockTxid,
      output: outputs,
      input: [],
    });
  }

  /**
   * Creates a mock transaction output with the specified amount.
   *
   * @param satoshis - The amount in satoshis.
   * @returns A mocked TxOut object.
   */
  function createMockOutput(satoshis: number): TxOut {
    const mockAmount = mock<Amount>();
    mockAmount.to_sat.mockReturnValue(BigInt(satoshis));
    mockAmount.to_btc.mockReturnValue(satoshis / 100_000_000);

    const mockScript = mock<ScriptBuf>();
    mockScript.is_op_return.mockReturnValue(false);

    return mock<TxOut>({
      script_pubkey: mockScript,
      value: mockAmount,
    });
  }

  /**
   * Creates a mock Bitcoin account.
   *
   * @param sentSatoshis - The sent amount in satoshis.
   * @param feeSatoshis - The fee amount in satoshis.
   * @returns A mocked BitcoinAccount object.
   */
  function createMockAccount(
    sentSatoshis = 100000,
    feeSatoshis = 281,
  ): MockProxy<BitcoinAccount> {
    const sentAmount = mock<Amount>();
    sentAmount.to_btc.mockReturnValue(sentSatoshis / 100_000_000);

    const feeAmount = mock<Amount>();
    feeAmount.to_sat.mockReturnValue(BigInt(feeSatoshis));
    feeAmount.to_btc.mockReturnValue(feeSatoshis / 100_000_000);

    const account = mock<BitcoinAccount>();
    account.id = ACCOUNT_ID;
    account.network = 'bitcoin';
    account.addressType = 'p2wpkh';
    account.sentAndReceived.mockReturnValue([sentAmount, mock<Amount>()]);
    account.calculateFee.mockReturnValue(feeAmount);
    account.isMine.mockReturnValue(false);
    account.isChange.mockReturnValue(false);

    return account;
  }

  it.each([64, 77])(
    'emits a valid transaction with a %s-satoshi fee',
    (fee) => {
      const account = createMockAccount(100000, fee);
      const output = createMockOutput(1);
      const transaction = createMockTransaction('small-fee', [output]);
      vi.mocked(Address.from_script).mockReturnValue({
        toString: () => 'bc1qrecipient',
      } as Address);

      const result = mapToTransaction(account, {
        tx: transaction,
        txid: transaction.compute_txid(),
        chain_position: { anchor: undefined, last_seen: undefined },
      } as unknown as WalletTx);

      expect(() => assert(result, TransactionStruct)).not.toThrow();
      expect(result.to[0]).toMatchObject({ asset: { amount: '0.00000001' } });
    },
  );

  it('keeps a self-send recipient output that is owned by the account', () => {
    const account = createMockAccount();
    // Self-send: recipient (external keychain) + change (internal keychain).
    // Both are owned by the account, so filtering on `isMine` alone would
    // drop the recipient and leave `to` empty.
    const recipientOutput = createMockOutput(5000);
    const changeOutput = createMockOutput(94719);
    const transaction = createMockTransaction('selfsend456', [
      recipientOutput,
      changeOutput,
    ]);

    account.isMine.mockReturnValue(true);
    account.isChange
      .mockReturnValueOnce(false) // recipient output (external)
      .mockReturnValueOnce(true); // change output (internal)

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1q0qr9ulgwv7hwp2xrhlkz0zs6eqxsm4kwnn757m',
        }) as unknown as Address,
    );

    const result = mapToTransaction(account, {
      tx: transaction,
      txid: transaction.compute_txid(),
      chain_position: { anchor: undefined, last_seen: undefined },
    } as unknown as WalletTx);

    expect(result.type).toBe('send');
    expect(result.to).toHaveLength(1);
    expect(result.to[0]?.address).toBe(
      'bc1q0qr9ulgwv7hwp2xrhlkz0zs6eqxsm4kwnn757m',
    );
    const asset = result.to[0]?.asset;
    expect(asset?.fungible).toBe(true);
    expect((asset as { amount?: string }).amount).toBe('0.00005');
  });

  it('filters out change for a regular send to a foreign address', () => {
    const account = createMockAccount();
    const changeOutput = createMockOutput(94719);
    const recipientOutput = createMockOutput(5000);
    const transaction = createMockTransaction('regularsend789', [
      changeOutput,
      recipientOutput,
    ]);

    account.isChange
      .mockReturnValueOnce(true) // change output
      .mockReturnValueOnce(false); // recipient output

    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1qstku2y3pfh9av50lxj55arm8r5gj8tf2yv5nxz',
        }) as unknown as Address,
    );

    const result = mapToTransaction(account, {
      tx: transaction,
      txid: transaction.compute_txid(),
      chain_position: { anchor: undefined, last_seen: undefined },
    } as unknown as WalletTx);

    expect(result.to).toHaveLength(1);
    expect(result.to[0]?.address).toBe(
      'bc1qstku2y3pfh9av50lxj55arm8r5gj8tf2yv5nxz',
    );
  });

  it('populates from for a receive using the indexer-provided senders', () => {
    const account = createMockAccount(0); // received: sent amount is 0
    const output = createMockOutput(5000);
    const transaction = createMockTransaction('receive111', [output]);

    account.isMine.mockReturnValue(true);
    vi.mocked(Address.from_script).mockImplementationOnce(
      () =>
        ({
          toString: () => 'bc1qreceiveoutput',
        }) as unknown as Address,
    );

    const result = mapToTransaction(
      account,
      {
        tx: transaction,
        txid: transaction.compute_txid(),
        chain_position: { anchor: undefined, last_seen: undefined },
      } as unknown as WalletTx,
      ['bc1qsender1', 'bc1qsender2'],
    );

    expect(result.type).toBe('receive');
    expect(result.from.map((movement) => movement.address)).toStrictEqual([
      'bc1qsender1',
      'bc1qsender2',
    ]);
    expect(result.from[0]?.asset).toStrictEqual({
      amount: '0',
      fungible: true,
      unit: 'BTC',
      type: Caip19Asset.Bitcoin,
    });
  });

  it('deduplicates and ignores empty senders for a receive', () => {
    const account = createMockAccount(0);
    const output = createMockOutput(5000);
    const transaction = createMockTransaction('receive222', [output]);

    account.isMine.mockReturnValue(true);
    vi.mocked(Address.from_script).mockImplementationOnce(
      () => ({ toString: () => 'bc1qreceiveoutput' }) as unknown as Address,
    );

    const result = mapToTransaction(
      account,
      {
        tx: transaction,
        txid: transaction.compute_txid(),
        chain_position: { anchor: undefined, last_seen: undefined },
      } as unknown as WalletTx,
      ['bc1qsender1', 'bc1qsender1', 'bc1qsender2'],
    );

    expect(result.from.map((movement) => movement.address)).toStrictEqual([
      'bc1qsender1',
      'bc1qsender2',
    ]);
  });

  it('leaves from empty for a receive when no senders were resolved', () => {
    const account = createMockAccount(0);
    const output = createMockOutput(5000);
    const transaction = createMockTransaction('receive333', [output]);

    account.isMine.mockReturnValue(true);
    vi.mocked(Address.from_script).mockImplementationOnce(
      () => ({ toString: () => 'bc1qreceiveoutput' }) as unknown as Address,
    );

    const result = mapToTransaction(account, {
      tx: transaction,
      txid: transaction.compute_txid(),
      chain_position: { anchor: undefined, last_seen: undefined },
    } as unknown as WalletTx);

    expect(result.from).toStrictEqual([]);
  });
});

describe('mapToUtxo', () => {
  const createUtxo = (): LocalOutput =>
    mock<LocalOutput>({
      derivation_index: 3,
      outpoint: { toString: () => 'txid:0' },
      txout: {
        value: { to_sat: () => 5000n },
        script_pubkey: {
          to_asm_string: () => 'asm-script',
          to_hex_string: () => 'deadbeef',
        },
      },
    });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps a wallet UTXO to a keyring UTXO', () => {
    vi.spyOn(Address, 'from_script').mockReturnValue({
      toString: () => 'bc1qaddress',
    } as unknown as Address);

    expect(mapToUtxo(createUtxo(), 'bitcoin')).toStrictEqual({
      derivationIndex: 3,
      outpoint: 'txid:0',
      value: '5000',
      scriptPubkey: 'asm-script',
      scriptPubkeyHex: 'deadbeef',
      address: 'bc1qaddress',
    });
  });

  it('leaves the address undefined when the script cannot be decoded', () => {
    vi.spyOn(Address, 'from_script').mockImplementation(() => {
      throw new Error('invalid script');
    });

    expect(mapToUtxo(createUtxo(), 'bitcoin').address).toBeUndefined();
  });
});
