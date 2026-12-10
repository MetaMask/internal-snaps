import { TransactionType } from '@metamask/keyring-api';
import type { CaipAssetType } from '@metamask/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchFlags, encode, GlobalFlags, PaymentFlags } from 'xrpl';
import type { Batch, Payment } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { KEYRING_ACCOUNT_TYPE } from '../../constants';
import {
  NATIVE,
  USDC_IOU,
} from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { Transaction } from '../../services/transaction';
import { parseIouAsset } from '../../utils';
import { TrackTransactionHandler } from '../cronjob/trackTransaction';
import type { SignAndSendTransactionJsonRpcRequest } from './api';
import { ClientRequestMethod } from './api';
import { SignAndSendTransactionHandler } from './signAndSendTransaction';

vi.mock('../cronjob/trackTransaction', () => ({
  TrackTransactionHandler: {
    scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
  },
}));

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const scope = KnownCaip2ChainId.Mainnet;
const txHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

describe('SignAndSendTransactionHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fundedAccount(): OnChainAccount {
    return OnChainAccount.fromSerializable({
      accountId: address,
      sequenceNumber: '1',
      scope,
      meta: {
        ownerCount: 0,
        sponsoringAccountCount: 0,
        sponsoringOwnerCount: 0,
        sponsoredOwnerCount: 0,
        paysOwnBaseReserve: true,
        flags: {},
      },
      balances: [],
      rawNativeBalance: '20000000',
    });
  }

  type BuildHandlerResult = {
    handler: SignAndSendTransactionHandler;
    request: (
      destAssetId?: CaipAssetType,
    ) => SignAndSendTransactionJsonRpcRequest;
    transactionService: {
      createValidatedSwapTransaction: ReturnType<typeof vi.fn>;
      sendTransaction: ReturnType<typeof vi.fn>;
      savePendingKeyringTransaction: ReturnType<typeof vi.fn>;
      keyringTransactionBuilder: {
        getBaseFees: ReturnType<typeof vi.fn>;
      };
    };
    analyticsService: {
      trackTransactionSubmitted: ReturnType<typeof vi.fn>;
    };
    wallet: {
      signTransaction: ReturnType<typeof vi.fn>;
    };
    createValidatedSwapTransaction: ReturnType<typeof vi.fn>;
  };

  function buildHandler(overrides?: {
    createValidatedSwapTransaction?: ReturnType<typeof vi.fn>;
    savePendingKeyringTransaction?: ReturnType<typeof vi.fn>;
    payment?: Partial<Payment>;
    batch?: Batch;
  }): BuildHandlerResult {
    const onChainAccount = fundedAccount();
    const transaction = new Transaction(
      overrides?.batch ?? {
        TransactionType: 'Payment',
        Account: address,
        Destination: address,
        Amount: '1',
        Fee: '12',
        Sequence: 1,
        ...overrides?.payment,
      },
      scope,
    );
    const encodedTransaction = encode(transaction.getRaw());

    type TestLogger = {
      withPrefix: () => TestLogger;
      debug: ReturnType<typeof vi.fn>;
      info: ReturnType<typeof vi.fn>;
      warn: ReturnType<typeof vi.fn>;
      error: ReturnType<typeof vi.fn>;
    };
    const logger: TestLogger = {
      withPrefix: () => logger,
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const wallet = {
      signTransaction: vi.fn().mockReturnValue({
        signedTransaction: 'SIGNED',
      }),
    };

    const accountResolver = {
      resolveAccount: vi.fn().mockResolvedValue({
        account: {
          id: accountId,
          address,
          type: KEYRING_ACCOUNT_TYPE,
        },
        onChainAccount,
        wallet,
      }),
    };

    const createValidatedSwapTransaction =
      overrides?.createValidatedSwapTransaction ??
      vi.fn().mockResolvedValue(transaction);
    const savePendingKeyringTransaction =
      overrides?.savePendingKeyringTransaction ??
      vi.fn().mockResolvedValue(undefined);

    const transactionService = {
      createValidatedSwapTransaction,
      sendTransaction: vi.fn().mockResolvedValue(txHash),
      savePendingKeyringTransaction,
      keyringTransactionBuilder: {
        getBaseFees: vi.fn().mockReturnValue([]),
      },
    };

    const assetMetadataService = {
      resolve: vi.fn().mockImplementation(async (assetId: string) => ({
        assetId,
        symbol: assetId === NATIVE ? 'XRP' : 'USDC',
        units: [{ symbol: assetId === NATIVE ? 'XRP' : 'USDC', decimals: 6 }],
      })),
    };

    const analyticsService = {
      trackTransactionSubmitted: vi.fn().mockResolvedValue(undefined),
    };

    const handler = new SignAndSendTransactionHandler({
      logger: logger as never,
      accountResolver: accountResolver as never,
      transactionService: transactionService as never,
      assetMetadataService: assetMetadataService as never,
      analyticsService: analyticsService as never,
    });

    function request(
      destAssetId: CaipAssetType = USDC_IOU,
    ): SignAndSendTransactionJsonRpcRequest {
      return {
        jsonrpc: '2.0' as const,
        id: 1,
        method: ClientRequestMethod.SignAndSendTransaction,
        params: {
          accountId,
          scope,
          transaction: encodedTransaction,
          options: {
            sourceAssetId: NATIVE,
            destAssetId,
          },
        },
      };
    }

    return {
      handler,
      request,
      transactionService,
      analyticsService,
      wallet,
      createValidatedSwapTransaction,
    };
  }

  it('signs, sends, and schedules tracking for a same-chain swap transaction', async () => {
    const {
      handler,
      request,
      transactionService,
      analyticsService,
      wallet,
      createValidatedSwapTransaction,
    } = buildHandler({
      payment: {
        SendMax: '5000000',
        Amount: {
          currency: parseIouAsset(USDC_IOU).assetCode,
          issuer: parseIouAsset(USDC_IOU).assetIssuer,
          value: '10',
        },
        DeliverMin: {
          currency: parseIouAsset(USDC_IOU).assetCode,
          issuer: parseIouAsset(USDC_IOU).assetIssuer,
          value: '9.9',
        },
        Flags: PaymentFlags.tfPartialPayment,
      },
    });

    expect(await handler.handle(request())).toStrictEqual({
      transactionId: txHash,
    });
    expect(createValidatedSwapTransaction).toHaveBeenCalled();
    expect(wallet.signTransaction).toHaveBeenCalled();
    expect(transactionService.sendTransaction).toHaveBeenCalled();
    expect(analyticsService.trackTransactionSubmitted).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionType: TransactionType.Swap,
      }),
    );
    expect(
      transactionService.savePendingKeyringTransaction,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          fromAsset: expect.objectContaining({ amount: '5', type: NATIVE }),
          toAsset: expect.objectContaining({ amount: '9.9', type: USDC_IOU }),
        }),
      }),
    );
    expect(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).toHaveBeenCalledWith({
      scope,
      txId: txHash,
      accountIdsOrAddresses: [accountId],
      transactionType: TransactionType.Swap,
    });
  });

  const { assetCode: currency, assetIssuer: issuer } = parseIouAsset(USDC_IOU);
  const feeRecipient = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

  it.each([
    ['source', '100000', '5.1', '9.9'],
    ['destination', { currency, issuer, value: '0.15' }, '5', '9.75'],
    [
      'destination with issuer transfer charges',
      { currency, issuer, value: '0.15' },
      '5',
      '9.7485',
      { currency, issuer, value: '0.1515' },
    ],
    [
      'destination with a higher debit cap',
      { currency, issuer, value: '0.15' },
      '5',
      '9.74',
      { currency, issuer, value: '0.16' },
    ],
    [
      'destination above the floor',
      { currency, issuer, value: '9.95' },
      '5',
      '0',
    ],
  ] as const)(
    'includes a %s fee payment in the pending swap bounds',
    async (
      _feeSide,
      feeAmount,
      sendAmount,
      destAmount,
      feeSendMax?: Payment['SendMax'],
    ) => {
      const { handler, request, transactionService } = buildHandler({
        batch: {
          TransactionType: 'Batch',
          Account: address,
          Sequence: 1,
          Fee: '100',
          LastLedgerSequence: 1030,
          Flags: BatchFlags.tfAllOrNothing,
          RawTransactions: [
            {
              RawTransaction: {
                TransactionType: 'TrustSet',
                Account: address,
                Sequence: 2,
                Fee: '0',
                SigningPubKey: '',
                Flags: GlobalFlags.tfInnerBatchTxn,
                LimitAmount: { currency, issuer, value: '100' },
              },
            },
            {
              RawTransaction: {
                TransactionType: 'Payment',
                Account: address,
                Destination: address,
                Sequence: 3,
                Fee: '0',
                SigningPubKey: '',
                Flags:
                  GlobalFlags.tfInnerBatchTxn + PaymentFlags.tfPartialPayment,
                SendMax: '5000000',
                Amount: { currency, issuer, value: '10' },
                DeliverMin: { currency, issuer, value: '9.9' },
              },
            },
            {
              RawTransaction: {
                TransactionType: 'Payment',
                Account: address,
                Destination: feeRecipient,
                Sequence: 4,
                Fee: '0',
                SigningPubKey: '',
                Flags: GlobalFlags.tfInnerBatchTxn,
                Amount: feeAmount,
                SendMax: feeSendMax,
              },
            },
          ],
        },
      });

      expect(await handler.handle(request())).toStrictEqual({
        transactionId: txHash,
      });
      expect(
        transactionService.savePendingKeyringTransaction,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            fromAsset: expect.objectContaining({
              amount: sendAmount,
              type: NATIVE,
            }),
            toAsset: expect.objectContaining({
              amount: destAmount,
              type: USDC_IOU,
            }),
          }),
        }),
      );
    },
  );

  it('marks an undecoded cross-chain transaction as a bridge send', async () => {
    const { handler, request, transactionService } = buildHandler();

    await handler.handle(request('eip155:1/slip44:60'));

    expect(
      transactionService.savePendingKeyringTransaction,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          transactionType: TransactionType.BridgeSend,
          from: [],
          to: [],
        }),
      }),
    );
  });

  it('does not sign or submit when validation fails', async () => {
    const { handler, request, transactionService, wallet } = buildHandler({
      createValidatedSwapTransaction: vi
        .fn()
        .mockRejectedValue(new Error('invalid quote')),
    });

    await expect(handler.handle(request())).rejects.toThrow('invalid quote');
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(transactionService.sendTransaction).not.toHaveBeenCalled();
  });

  it('returns the submitted hash even when tracking cannot be scheduled', async () => {
    const { handler, request } = buildHandler();
    vi.mocked(
      TrackTransactionHandler.scheduleBackgroundEvent,
    ).mockRejectedValueOnce(new Error('schedule failed'));

    expect(await handler.handle(request())).toStrictEqual({
      transactionId: txHash,
    });
  });

  it('logs and still resolves when persisting the pending transaction fails', async () => {
    const { handler, request } = buildHandler({
      savePendingKeyringTransaction: vi
        .fn()
        .mockRejectedValue(new Error('persist failed')),
    });

    expect(await handler.handle(request())).toStrictEqual({
      transactionId: txHash,
    });
  });
});
