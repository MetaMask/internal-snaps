import { TransactionStatus } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';
import {
  BatchFlags,
  decode,
  encode,
  GlobalFlags,
  hashes,
  PaymentFlags,
} from 'xrpl';
import type { Batch, Payment, Transaction as XrplTransaction } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { IOU_DECIMAL_PLACES, LEDGER_SEQUENCE_OFFSET } from '../../constants';
import { getSlip44AssetId, toCaip19IouAssetId } from '../../utils';
import {
  AccountNotActivatedException,
  TransactionNotFoundException,
  XrplTransactionType,
} from '../network';
import type { NetworkService } from '../network';
import { OnChainAssetType } from '../on-chain-account';
import type { OnChainAccountService } from '../on-chain-account';
import type { OnChainAccountSerializableFull } from '../on-chain-account/api';
import { OnChainAccount } from '../on-chain-account/OnChainAccount';
import { Wallet } from '../wallet';
import { createEd25519XrplWallet } from '../wallet/__mocks__/wallet.fixtures';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  InvalidAssetForCreateAccountException,
  TransactionDeserializationException,
  TransactionValidationException,
} from './exceptions';
import { TransactionAutofillerFillItems } from './TransactionAutofiller';
import type { TransactionRepository } from './TransactionRepository';
import { TransactionService } from './TransactionService';

const accountAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const peerAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const issuer = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const scope = KnownCaip2ChainId.Mainnet;
const iouAssetId = toCaip19IouAssetId(scope, 'USD', issuer);
const nativeAssetId = getSlip44AssetId(scope);
const baseFeeDrops = 12;
const feeMultiplier = 10;

function fetchedAccount(
  address: string,
  overrides: Readonly<Record<string, OnChainAccount>> = {},
): OnChainAccount {
  return (
    overrides[address] ?? account({ accountId: address, sequenceNumber: '1' })
  );
}

function accountOrUnactivated(
  address: string,
  unactivated: ReadonlySet<string>,
): OnChainAccount {
  if (unactivated.has(address)) {
    throw new AccountNotActivatedException(address, scope);
  }
  return fetchedAccount(address);
}

function account(params: {
  accountId: string;
  sequenceNumber?: string;
  rawNativeBalance?: string;
  iouBalance?: string;
  requireDestTag?: boolean;
  transferRate?: number;
}): OnChainAccount {
  const balances: OnChainAccountSerializableFull['balances'] = [];
  if (params.iouBalance !== undefined) {
    balances.push({
      type: OnChainAssetType.Iou,
      assetId: iouAssetId,
      balance: params.iouBalance,
      decimals: IOU_DECIMAL_PLACES,
      limit: '100',
      qualityIn: 0,
      qualityOut: 0,
    });
  }
  return OnChainAccount.fromSerializable({
    accountId: params.accountId,
    sequenceNumber: params.sequenceNumber ?? '42',
    scope,
    rawNativeBalance: params.rawNativeBalance ?? '20000000',
    meta: {
      ownerCount: params.iouBalance === undefined ? 0 : 1,
      sponsoringAccountCount: 0,
      sponsoringOwnerCount: 0,
      sponsoredOwnerCount: 0,
      paysOwnBaseReserve: true,
      ...(params.requireDestTag === true
        ? { flags: { lsfRequireDestTag: true } }
        : {}),
      ...(params.transferRate === undefined
        ? {}
        : { transferRate: params.transferRate }),
    },
    balances,
  });
}

describe('TransactionService', () => {
  const fetchValidatedLedgerIndex = vi.fn(async () => 1_000);
  const getBaseFee = vi.fn(async () => new BigNumber(baseFeeDrops));
  const fetchDepositAuthorized = vi.fn(async () => true);
  const sendTransaction = vi.fn(async () => 'abc');
  const fetchTransaction = vi.fn();
  const fetchAccountWithBalances = vi.fn();
  const findByAccountId = vi.fn(async () => []);

  const logger = {
    withPrefix() {
      return this;
    },
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;

  let service: TransactionService;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchAccountWithBalances.mockImplementation(async (address: string) =>
      account({ accountId: address, sequenceNumber: '1' }),
    );
    service = new TransactionService({
      logger,
      transactionRepository: {
        findByAccountId,
      } as unknown as TransactionRepository,
      networkService: {
        fetchValidatedLedgerIndex,
        getBaseFee,
        fetchDepositAuthorized,
        sendTransaction,
        fetchTransaction,
      } as unknown as NetworkService,
      onChainAccountService: {
        fetchAccountWithBalances,
        bindAssetsBalancesFromOnChain: vi.fn(),
      } as unknown as OnChainAccountService,
    });
  });

  it('builds a native payment without NetworkID', async () => {
    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      amount: new BigNumber(1_000_000),
      assetId: nativeAssetId,
      destination: peerAddress,
    });

    expect(transaction.transactionType).toBe(XrplTransactionType.Payment);
    expect(transaction.account).toBe(accountAddress);
    expect(transaction.sequence).toBe(42);
    expect(transaction.fee.toFixed(0)).toBe(
      String(baseFeeDrops * feeMultiplier),
    );
    expect(transaction.lastLedgerSequence).toBe(1_000 + LEDGER_SEQUENCE_OFFSET);
    expect(transaction.getRaw()).not.toHaveProperty('NetworkID');
    expect(transaction.getRaw().Amount).toBe('1000000');
  });

  it('builds an IOU payment with a 15-digit value', async () => {
    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({
        accountId: accountAddress,
        iouBalance: '20',
      }),
      scope,
      amount: new BigNumber('12.5'),
      assetId: iouAssetId,
      destination: issuer,
    });

    expect(transaction.getRaw().Amount).toStrictEqual({
      currency: 'USD',
      issuer,
      value: '12.500000000000000',
    });
    expect(transaction.getRaw()).not.toHaveProperty('SendMax');
    expect(transaction.getRaw()).not.toHaveProperty('NetworkID');
    expect(transaction.fee.toFixed(0)).toBe(
      String(baseFeeDrops * feeMultiplier),
    );
    // Redeem: destination is the issuer — one AccountRoot load, no trust line.
    expect(fetchAccountWithBalances).toHaveBeenCalledTimes(1);
    expect(fetchAccountWithBalances).toHaveBeenCalledWith(issuer, scope, [
      iouAssetId,
    ]);
  });

  it('sets SendMax on holder-to-holder IOU payments with a transfer fee', async () => {
    fetchAccountWithBalances.mockImplementation(async (address: string) =>
      fetchedAccount(address, {
        [issuer]: account({
          accountId: issuer,
          sequenceNumber: '1',
          transferRate: 1_010_000_000,
        }),
        [peerAddress]: account({
          accountId: peerAddress,
          sequenceNumber: '1',
          iouBalance: '0',
        }),
      }),
    );

    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({
        accountId: accountAddress,
        iouBalance: '200',
      }),
      scope,
      amount: new BigNumber('100'),
      assetId: iouAssetId,
      destination: peerAddress,
    });

    expect(transaction.getRaw().Amount).toStrictEqual({
      currency: 'USD',
      issuer,
      value: '100.000000000000000',
    });
    expect(transaction.getRaw().SendMax).toStrictEqual({
      currency: 'USD',
      issuer,
      value: '101.000000000000000',
    });
    expect(fetchAccountWithBalances).toHaveBeenCalledWith(peerAddress, scope, [
      iouAssetId,
    ]);
    expect(fetchAccountWithBalances).toHaveBeenCalledWith(issuer, scope, []);
    expect(
      fetchAccountWithBalances.mock.calls.filter(
        ([address]) => address === issuer,
      ),
    ).toHaveLength(1);
  });

  it('attaches a numeric destination tag', async () => {
    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      amount: new BigNumber(1_000_000),
      assetId: nativeAssetId,
      destination: peerAddress,
      destinationTag: 1234,
    });

    expect(transaction.destinationTag).toBe(1234);
  });

  it('passes preflight with fee-only autofill on a self-send', async () => {
    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      amount: new BigNumber(1_000_000),
      assetId: nativeAssetId,
      destination: accountAddress,
      useCache: true,
      autoFill: {
        fillItems: new Set([TransactionAutofillerFillItems.fee]),
      },
    });

    expect(transaction.fee.toFixed(0)).toBe(
      String(baseFeeDrops * feeMultiplier),
    );
    // Sequence comes from the builder snapshot; LLS is intentionally omitted.
    expect(transaction.sequence).toBe(42);
    expect(transaction.getRaw().LastLedgerSequence).toBeUndefined();
    expect(fetchAccountWithBalances).not.toHaveBeenCalled();
    expect(fetchValidatedLedgerIndex).not.toHaveBeenCalled();
  });

  it('rejects an IOU payment to an unactivated destination', async () => {
    fetchAccountWithBalances.mockImplementation(async (address: string) =>
      accountOrUnactivated(address, new Set([peerAddress])),
    );

    await expect(
      service.createValidatedSendTransaction({
        onChainAccount: account({
          accountId: accountAddress,
          iouBalance: '20',
        }),
        scope,
        amount: new BigNumber('1'),
        assetId: iouAssetId,
        destination: peerAddress,
      }),
    ).rejects.toBeInstanceOf(InvalidAssetForCreateAccountException);
  });

  it('preloads peer accounts with the requested asset ids', async () => {
    await service.createValidatedSendTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      amount: new BigNumber(1_000_000),
      assetId: nativeAssetId,
      destination: peerAddress,
      useCache: true,
    });

    expect(fetchAccountWithBalances).toHaveBeenCalledWith(
      peerAddress,
      scope,
      [],
    );
  });

  it('assertSenderCanCoverSendAmount accepts a funded IOU balance', async () => {
    expect(
      await service.assertSenderCanCoverSendAmount({
        onChainAccount: account({
          accountId: accountAddress,
          iouBalance: '20',
        }),
        scope,
        assetId: iouAssetId,
        amount: new BigNumber('1'),
        useCache: true,
      }),
    ).toBeUndefined();
    expect(fetchAccountWithBalances).not.toHaveBeenCalled();
  });

  it('assertSenderCanCoverSendAmount rejects when the IOU balance is too low', async () => {
    await expect(
      service.assertSenderCanCoverSendAmount({
        onChainAccount: account({
          accountId: accountAddress,
          iouBalance: '1',
        }),
        scope,
        assetId: iouAssetId,
        amount: new BigNumber('2'),
        useCache: true,
      }),
    ).rejects.toBeInstanceOf(InsufficientBalanceException);
  });

  it('assertSenderCanCoverSendAmount rejects when spendable XRP cannot cover the fee', async () => {
    await expect(
      service.assertSenderCanCoverSendAmount({
        onChainAccount: account({
          accountId: accountAddress,
          // 1 XRP base reserve only — nothing left for fees.
          rawNativeBalance: '1000000',
          iouBalance: '20',
        }),
        scope,
        assetId: iouAssetId,
        amount: new BigNumber('1'),
        useCache: true,
      }),
    ).rejects.toBeInstanceOf(InsufficientBalanceToCoverFeeException);
  });

  it('builds a TrustSet', async () => {
    const transaction = await service.createValidatedChangeTrustTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      assetId: iouAssetId,
      limit: '1000',
    });

    expect(transaction.transactionType).toBe(XrplTransactionType.TrustSet);
    expect(transaction.getRaw().LimitAmount).toStrictEqual({
      currency: 'USD',
      issuer,
      value: '1000',
    });
    expect(transaction.getRaw()).not.toHaveProperty('NetworkID');
    expect(transaction.lastLedgerSequence).toBe(1_000 + LEDGER_SEQUENCE_OFFSET);
    expect(fetchAccountWithBalances).not.toHaveBeenCalled();
  });

  describe('createValidatedSwapTransaction', () => {
    const payment = {
      TransactionType: 'Payment',
      Account: accountAddress,
      Destination: peerAddress,
      Amount: '1000000',
      Fee: '12',
      Sequence: 42,
      LastLedgerSequence: 1020,
    } as const satisfies Payment;
    const swapPayment = {
      ...payment,
      Destination: accountAddress,
      Amount: { currency: 'USD', issuer, value: '10' },
      DeliverMin: { currency: 'USD', issuer, value: '9.9' },
      SendMax: '5000000',
      Flags: PaymentFlags.tfPartialPayment,
    } as const satisfies Payment;
    const { LastLedgerSequence: _expiry, ...innerSwap } = swapPayment;
    const batch = {
      TransactionType: 'Batch',
      Account: accountAddress,
      Fee: '48',
      Sequence: 42,
      LastLedgerSequence: 1020,
      Flags: BatchFlags.tfAllOrNothing,
      RawTransactions: [
        {
          RawTransaction: {
            TransactionType: 'TrustSet',
            Account: accountAddress,
            LimitAmount: { currency: 'USD', issuer, value: '100' },
            Fee: '0',
            SigningPubKey: '',
            Flags: GlobalFlags.tfInnerBatchTxn,
            Sequence: 43,
          },
        },
        {
          RawTransaction: {
            ...innerSwap,
            Fee: '0',
            SigningPubKey: '',
            Flags: PaymentFlags.tfPartialPayment + GlobalFlags.tfInnerBatchTxn,
            Sequence: 44,
          },
        },
        {
          RawTransaction: {
            ...payment,
            LastLedgerSequence: undefined,
            Fee: '0',
            SigningPubKey: '',
            Flags: GlobalFlags.tfInnerBatchTxn,
            Sequence: 45,
          },
        },
      ] as const,
    } satisfies Batch;

    it.each([payment, swapPayment, batch])(
      'validates Bridge API hex without rewriting its fee, fields, or sequence ($TransactionType)',
      async (raw) => {
        const transaction = encode(raw);
        const validated = await service.createValidatedSwapTransaction({
          onChainAccount: account({
            accountId: accountAddress,
            iouBalance: '0',
          }),
          scope,
          transaction,
        });

        expect(validated.toString()).toBe(transaction);
        expect(getBaseFee).not.toHaveBeenCalled();
      },
    );

    describe('destination IOU fee', () => {
      function quoteWithFee(fee: string, sendMax: string): string {
        return encode({
          ...batch,
          Fee: '100',
          RawTransactions: [
            batch.RawTransactions[0],
            batch.RawTransactions[1],
            {
              RawTransaction: {
                ...batch.RawTransactions[2].RawTransaction,
                Amount: { currency: 'USD', issuer, value: fee },
                SendMax: { currency: 'USD', issuer, value: sendMax },
              },
            },
          ],
        });
      }

      beforeEach(() => {
        fetchAccountWithBalances.mockImplementation(async (address: string) =>
          fetchedAccount(address, {
            [peerAddress]: account({ accountId: peerAddress, iouBalance: '0' }),
            [issuer]: account({
              accountId: issuer,
              transferRate: 1_010_000_000,
            }),
          }),
        );
      });

      it('covers the fee from swap proceeds after creating a trust line', async () => {
        const transaction = quoteWithFee('1', '1.01');
        const validated = await service.createValidatedSwapTransaction({
          onChainAccount: account({ accountId: accountAddress }),
          scope,
          transaction,
        });

        expect(validated.toString()).toBe(transaction);
      });

      it('rejects a fee that exceeds the minimum even if the maximum covers it', async () => {
        await expect(
          service.createValidatedSwapTransaction({
            onChainAccount: account({ accountId: accountAddress }),
            scope,
            transaction: quoteWithFee('9.85', '9.9485'),
          }),
        ).rejects.toBeInstanceOf(InsufficientBalanceException);
      });
    });

    it('covers a destination XRP fee with the minimum swap proceeds above reserve', async () => {
      const transaction = encode({
        ...batch,
        RawTransactions: [
          {
            RawTransaction: {
              ...batch.RawTransactions[1].RawTransaction,
              Sequence: 43,
              Amount: '1000000',
              DeliverMin: '900000',
              SendMax: { currency: 'USD', issuer, value: '5' },
            },
          },
          {
            RawTransaction: {
              ...batch.RawTransactions[2].RawTransaction,
              Sequence: 44,
              Amount: '100000',
            },
          },
        ],
      });
      const validated = await service.createValidatedSwapTransaction({
        onChainAccount: account({
          accountId: accountAddress,
          rawNativeBalance: '1200048',
          iouBalance: '5',
        }),
        scope,
        transaction,
      });

      expect(validated.toString()).toBe(transaction);
    });

    const wallet = new Wallet(createEd25519XrplWallet());
    const signableBatch = {
      ...batch,
      Account: wallet.address,
      RawTransactions: batch.RawTransactions.map(({ RawTransaction }) => ({
        RawTransaction: {
          ...RawTransaction,
          Account: wallet.address,
          ...(RawTransaction.TransactionType === 'Payment' &&
          RawTransaction.Destination === accountAddress
            ? { Destination: wallet.address }
            : {}),
        },
      })),
    };

    it('signs and submits an atomic Batch without changing its quote terms', async () => {
      const quote = encode(signableBatch);
      const transaction = await service.createValidatedSwapTransaction({
        onChainAccount: account({ accountId: wallet.address }),
        scope,
        transaction: quote,
      });
      const { signedTransaction } = wallet.signTransaction(
        transaction.getRaw(),
      );
      const { SigningPubKey, TxnSignature, ...signedTerms } =
        decode(signedTransaction);

      expect(SigningPubKey).toBeDefined();
      expect(TxnSignature).toBeDefined();
      expect(signedTerms).toStrictEqual(decode(quote));
      expect(await service.sendTransaction({ scope, signedTransaction })).toBe(
        'abc',
      );
      expect(sendTransaction).toHaveBeenCalledWith(signedTransaction, scope);
    });

    it('rejects when the sender cannot cover the path payment spend cap', async () => {
      await expect(
        service.createValidatedSwapTransaction({
          onChainAccount: account({
            accountId: accountAddress,
            rawNativeBalance: '4000000',
            iouBalance: '0',
          }),
          scope,
          transaction: encode(swapPayment),
        }),
      ).rejects.toBeInstanceOf(InsufficientBalanceException);
    });

    it.each<[string, XrplTransaction]>([
      ['another signer', { ...payment, Account: peerAddress }],
      ['another network', { ...payment, NetworkID: 1025 }],
      ['a signature', { ...payment, TxnSignature: 'AB' }],
      ['a missing fee', { ...payment, Fee: undefined }],
      ['a fee above the Snap fee cap', { ...payment, Fee: '2000001' }],
      ['a stale sequence', { ...payment, Sequence: 41 }],
      ['a missing ledger bound', { ...payment, LastLedgerSequence: undefined }],
      ['an expired ledger bound', { ...payment, LastLedgerSequence: 1000 }],
      [
        'an unsupported operation',
        { ...payment, TransactionType: 'AccountSet' },
      ],
      ['a non-atomic batch', { ...batch, Flags: BatchFlags.tfIndependent }],
      [
        'an inner payment from another account',
        {
          ...batch,
          RawTransactions: [
            ...batch.RawTransactions.map(({ RawTransaction }) => ({
              RawTransaction: { ...RawTransaction, Account: peerAddress },
            })),
          ],
        },
      ],
    ])('rejects a bridge transaction with %s', async (_label, raw) => {
      await expect(
        service.createValidatedSwapTransaction({
          onChainAccount: account({ accountId: accountAddress }),
          scope,
          transaction: encode(raw),
        }),
      ).rejects.toBeInstanceOf(TransactionValidationException);
    });

    const ledgerIndex = 1000;
    const meta = { TransactionResult: 'tesSUCCESS' };
    const outerResult = {
      validated: true,
      ledger_index: ledgerIndex,
      meta,
      tx_json: batch,
    };

    it('confirms a Batch after finding every validated inner transaction', async () => {
      fetchTransaction.mockResolvedValueOnce(outerResult).mockResolvedValue({
        validated: true,
        ledger_index: ledgerIndex,
        meta: { ...meta, ParentBatchID: 'A'.repeat(64) },
      });

      const transaction = await service.fetchTransaction('a'.repeat(64), scope);
      expect(transaction.status).toBe(TransactionStatus.Confirmed);
      for (const { RawTransaction } of batch.RawTransactions) {
        expect(fetchTransaction).toHaveBeenCalledWith(
          hashes.hashSignedTx(RawTransaction),
          scope,
          { ledgerIndex },
        );
      }
    });

    it.each([
      [true, TransactionStatus.Failed],
      [false, TransactionStatus.Submitted],
    ])(
      'handles a missing Batch leg (ledger searched: %s)',
      async (searchedAll, status) => {
        fetchTransaction
          .mockResolvedValueOnce(outerResult)
          .mockRejectedValue(
            new TransactionNotFoundException('inner', { searchedAll }),
          );

        const transaction = await service.fetchTransaction('outer', scope);
        expect(transaction.status).toBe(status);
      },
    );

    it('rejects malformed transaction hex', async () => {
      await expect(
        service.createValidatedSwapTransaction({
          onChainAccount: account({ accountId: accountAddress }),
          scope,
          transaction: '00',
        }),
      ).rejects.toBeInstanceOf(TransactionDeserializationException);
    });
  });

  it('submits a pre-signed transaction without filling again', async () => {
    const { transaction } = await service.createValidatedSendTransaction({
      onChainAccount: account({ accountId: accountAddress }),
      scope,
      amount: new BigNumber(1_000_000),
      assetId: nativeAssetId,
      destination: peerAddress,
    });
    const signedTransaction = encode(transaction.getRaw());
    fetchValidatedLedgerIndex.mockClear();
    getBaseFee.mockClear();

    const hash = await service.sendTransaction({
      scope,
      signedTransaction,
    });

    expect(hash).toBe('abc');
    expect(sendTransaction).toHaveBeenCalledWith(signedTransaction, scope);
    expect(fetchValidatedLedgerIndex).not.toHaveBeenCalled();
    expect(getBaseFee).not.toHaveBeenCalled();
  });

  it.each([
    [1001, 1000, true],
    [1000, 1000, false],
    [999, 1000, false],
  ])(
    'detects LastLedgerSequence expiry (validated=%s, bound=%s)',
    async (validatedLedger, lastLedgerSequence, expired) => {
      fetchValidatedLedgerIndex.mockResolvedValueOnce(validatedLedger);

      const result = await service.hasPassedLastLedgerSequence(
        scope,
        lastLedgerSequence,
      );
      expect(result).toStrictEqual(expired);
      expect(fetchValidatedLedgerIndex).toHaveBeenCalledWith(scope);
    },
  );

  it('maps a validated ledger result when fetching a transaction', async () => {
    fetchTransaction.mockResolvedValue({
      status: 'success',
      validated: true,
      meta: { TransactionResult: 'tesSUCCESS' },
      tx_json: {
        TransactionType: 'Payment',
        Account: accountAddress,
        Destination: peerAddress,
        Amount: '10',
        Fee: '12',
        Sequence: 1,
      },
    });

    const transaction = await service.fetchTransaction('abc', scope);

    expect(transaction.status).toBe(TransactionStatus.Confirmed);
    expect(fetchTransaction).toHaveBeenCalledWith('abc', scope);
  });

  it('reads pending transactions for an account', async () => {
    await service.findByAccountId('account-1');

    expect(findByAccountId).toHaveBeenCalledWith('account-1');
  });
});
