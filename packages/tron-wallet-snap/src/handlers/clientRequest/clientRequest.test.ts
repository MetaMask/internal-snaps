import type { Asset } from '@metamask/assets-controller';
import {
  FeeType,
  TransactionType,
  TrxAccountType,
} from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type { AnalyticsService } from '@metamask/snap-networks-utils';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import type { JsonRpcRequest } from '@metamask/snaps-sdk';
import type { Infer } from '@metamask/superstruct';
import { BigNumber } from 'bignumber.js';
import { TronWeb } from 'tronweb';
import type { Types as TronwebTypes } from 'tronweb';
import type { MockedFunction, Mock } from 'vitest';

import type { SnapClient } from '../../clients/snap/SnapClient';
import type { TronWebFactory } from '../../clients/tronweb/TronWebFactory';
import {
  FALLBACK_FEE,
  FEE_LIMIT,
  Network,
  Networks,
  NULL_ADDRESS,
  TRACK_TX_INTERVAL,
  ZERO,
} from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import type { AccountsService } from '../../services/accounts/AccountsService';
import type { AssetsService } from '../../services/assets/AssetsService';
import type { ConfirmationHandler } from '../../services/confirmation/ConfirmationHandler';
import type { FeeCalculatorService } from '../../services/send/FeeCalculatorService';
import type { SendService } from '../../services/send/SendService';
import type { ComputeFeeResult } from '../../services/send/types';
import type { StakingService } from '../../services/staking/StakingService';
import { TransactionExpirationRefresherService } from '../../services/transaction-expiration-refresher/TransactionExpirationRefresherService';
import type { TransactionRawData } from '../../services/transaction-expiration-refresher/types';
import type { TransactionsService } from '../../services/transactions/TransactionsService';
import { trxToSun } from '../../utils/conversion';
import { mockLogger } from '../../utils/mockLogger';
import { BackgroundEventMethod } from '../cronjob/cronjob';
import { ClientRequestHandler } from './clientRequest';
import { ClientRequestMethod, SendErrorCodes } from './types';
import type { OnAmountInputRequestStruct } from './validation';

const TEST_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000';

/**
 * Builds a controller asset fixture for the request handler tests.
 *
 * @param options - The asset fields to build.
 * @param options.id - The CAIP-19 asset ID.
 * @param options.amount - The human-readable balance.
 * @param options.chainId - The CAIP-2 chain ID.
 * @param options.symbol - The asset symbol.
 * @param options.name - The asset name.
 * @param options.decimals - The asset decimals.
 * @param options.type - The token standard.
 * @returns The controller asset.
 */
function createMockAsset({
  id,
  amount,
  chainId = Network.Mainnet,
  symbol = 'TRX',
  name = 'Tron',
  decimals = 6,
  type = 'native',
}: {
  id: string;
  amount: string;
  chainId?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  type?: string;
}): Asset {
  return {
    id: id as Asset['id'],
    chainId: chainId as Asset['chainId'],
    balance: { amount },
    metadata: { type, symbol, name, decimals },
    price: {
      assetPriceType: 'fungible',
      price: 0,
      lastUpdated: 0,
      usdPrice: 0,
    },
    fiatValue: 0,
  };
}

const createPassThroughTransactionExpirationRefresherService =
  (): TransactionExpirationRefresherService =>
    ({
      ensureFreshMetadata: vi.fn(
        async <TransactionType>({
          transaction,
        }: {
          transaction: TransactionType;
        }) => transaction,
      ),
      ensureFreshRawData: vi.fn(
        async <RawDataType extends TransactionRawData>({
          rawData,
        }: {
          rawData: RawDataType;
        }) => rawData,
      ),
    }) as unknown as TransactionExpirationRefresherService;

/**
 * Creates a minimal TronKeyringAccount fixture for tests that only need
 * account identity and derivation metadata.
 *
 * @param overrides - Account fields to override on the default fixture.
 * @returns A Tron keyring account test fixture.
 */
const createMockExtendedKeyringAccount = (
  overrides: Partial<TronKeyringAccount> = {},
): TronKeyringAccount =>
  ({
    id: TEST_ACCOUNT_ID,
    address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
    entropySource: 'test-entropy',
    derivationPath: "m/44'/195'/0'/0/0",
    ...overrides,
  }) as TronKeyringAccount;

type MockTronWeb = {
  trx: {
    sign: Mock;
    signMessageV2: Mock;
    getCurrentBlock: Mock;
    getBlockByNumber: Mock;
    sendRawTransaction: Mock;
  };
  utils: {
    deserializeTx: { deserializeTransaction: Mock };
    transaction: {
      txJsonToPb: Mock;
      txPbToRawDataHex: Mock;
      txPbToTxID: Mock;
    };
  };
  transactionBuilder: {
    freezeBalanceV2: MockedFunction<
      TronWeb['transactionBuilder']['freezeBalanceV2']
    >;
  };
};

type MockTronWebFactory = {
  createClient: Mock;
  executeBroadcast: Mock;
};

const createMockTronWeb = (): MockTronWeb => ({
  trx: {
    sign: vi.fn(),
    signMessageV2: vi.fn(),
    getCurrentBlock: vi.fn(),
    getBlockByNumber: vi.fn(),
    sendRawTransaction: vi
      .fn()
      .mockResolvedValue({ result: true, txid: 'mock-tx-id' }),
  },
  utils: {
    deserializeTx: { deserializeTransaction: vi.fn() },
    transaction: {
      txJsonToPb: vi.fn((transaction: TronwebTypes.Transaction) => transaction),
      txPbToRawDataHex: vi.fn().mockReturnValue('1234567890abcdef'),
      txPbToTxID: vi.fn().mockReturnValue('mock-tx-id'),
    },
  },
  transactionBuilder: {
    freezeBalanceV2: vi.fn<TronWeb['transactionBuilder']['freezeBalanceV2']>(),
  },
});

const createMockTronWebFactory = (
  mockTronWeb: MockTronWeb,
): MockTronWebFactory => ({
  createClient: vi.fn().mockReturnValue(mockTronWeb),
  executeBroadcast: vi.fn(
    async (_scope: Network, broadcast: () => Promise<unknown>) => broadcast(),
  ),
});

type CreateClientRequestHandler = (
  overrides?: Partial<ConstructorParameters<typeof ClientRequestHandler>[0]>,
) => ClientRequestHandler;

type MockMethods<MethodNames extends PropertyKey> = {
  [MethodName in MethodNames]: Mock;
};

type WithClientRequestHandlerCallback<ReturnValue> = (payload: {
  handler: ClientRequestHandler;
  createHandler: CreateClientRequestHandler;
  mockAccountsService: MockMethods<
    | 'findById'
    | 'findByIdOrThrow'
    | 'findByIds'
    | 'deriveTronKeypair'
    | 'deriveTronKeypairs'
  >;
  mockAssetsService: MockMethods<
    | 'getAccountAssetsByIDs'
    | 'getAccountAssetByID'
    | 'fetchAccountAssetsByIDs'
    | 'fetchAccountAssetByID'
  >;
  mockSendService: MockMethods<
    'buildTransaction' | 'validateSend' | 'signAndSendTransaction'
  >;
  mockFeeCalculatorService: MockMethods<
    'computeFee' | 'getAccountActivationFee'
  >;
  mockStakingService: MockMethods<
    'stake' | 'unstake' | 'claimUnstakedTrx' | 'claimTrxStakingRewards'
  >;
  mockConfirmationHandler: MockMethods<
    'confirmClaimUnstakedTrx' | 'confirmTransactionRequest'
  >;
  mockTronWebFactory: MockTronWebFactory;
  mockTronWeb: MockTronWeb;
  mockTransactionExpirationRefresherService: MockMethods<
    'ensureFreshMetadata' | 'ensureFreshRawData'
  >;
  mockTransactionsService: MockMethods<'save'>;
  mockSnapClient: MockMethods<'scheduleBackgroundEvent' | 'trackError'>;
  mockAnalyticsService: MockMethods<'trackTransactionSubmitted'>;
}) => Promise<ReturnValue> | ReturnValue;

/**
 * Wraps tests by creating a fresh handler and fresh mocks.
 *
 * @param testFunction - The test body receiving the handler and relevant mocks.
 * @returns The return value of the callback.
 */
async function withClientRequestHandler<ReturnValue>(
  testFunction: WithClientRequestHandlerCallback<ReturnValue>,
): Promise<ReturnValue> {
  const mockAccountsService: MockMethods<
    | 'findById'
    | 'findByIdOrThrow'
    | 'findByIds'
    | 'deriveTronKeypair'
    | 'deriveTronKeypairs'
  > = {
    findById: vi.fn(),
    findByIdOrThrow: vi.fn(),
    findByIds: vi.fn(),
    deriveTronKeypair: vi.fn(),
    deriveTronKeypairs: vi.fn(),
  };

  const mockAssetsService: MockMethods<
    | 'getAccountAssetsByIDs'
    | 'getAccountAssetByID'
    | 'fetchAccountAssetsByIDs'
    | 'fetchAccountAssetByID'
  > = {
    getAccountAssetsByIDs: vi.fn(),
    getAccountAssetByID: vi.fn(),
    fetchAccountAssetsByIDs: vi.fn().mockResolvedValue([]),
    fetchAccountAssetByID: vi.fn().mockResolvedValue(null),
  };

  const mockSendService: MockMethods<
    'buildTransaction' | 'validateSend' | 'signAndSendTransaction'
  > = {
    buildTransaction: vi.fn(),
    validateSend: vi.fn(),
    signAndSendTransaction: vi.fn(),
  };

  const mockFeeCalculatorService: MockMethods<
    'computeFee' | 'getAccountActivationFee'
  > = {
    computeFee: vi.fn(),
    getAccountActivationFee: vi.fn(),
  };
  const mockStakingService: MockMethods<
    'stake' | 'unstake' | 'claimUnstakedTrx' | 'claimTrxStakingRewards'
  > = {
    stake: vi.fn(),
    unstake: vi.fn(),
    claimUnstakedTrx: vi.fn(),
    claimTrxStakingRewards: vi.fn(),
  };
  const mockConfirmationHandler: MockMethods<
    'confirmClaimUnstakedTrx' | 'confirmTransactionRequest'
  > = {
    confirmClaimUnstakedTrx: vi.fn(),
    confirmTransactionRequest: vi.fn(),
  };
  const mockTransactionExpirationRefresherService: MockMethods<
    'ensureFreshMetadata' | 'ensureFreshRawData'
  > =
    createPassThroughTransactionExpirationRefresherService() as unknown as MockMethods<
      'ensureFreshMetadata' | 'ensureFreshRawData'
    >;
  const mockTransactionsService: MockMethods<'save'> = {
    save: vi.fn(),
  };
  const mockSnapClient: MockMethods<'scheduleBackgroundEvent' | 'trackError'> =
    {
      scheduleBackgroundEvent: vi.fn(),
      trackError: vi.fn(),
    };

  const mockAnalyticsService: MockMethods<'trackTransactionSubmitted'> = {
    trackTransactionSubmitted: vi.fn(),
  };

  const mockTronWeb = createMockTronWeb();
  const mockTronWebFactory = createMockTronWebFactory(mockTronWeb);

  const createHandler: CreateClientRequestHandler = (overrides = {}) =>
    new ClientRequestHandler({
      logger: mockLogger,
      accountsService: mockAccountsService as unknown as AccountsService,
      assetsService: mockAssetsService as unknown as AssetsService,
      sendService: mockSendService as unknown as SendService,
      feeCalculatorService:
        mockFeeCalculatorService as unknown as FeeCalculatorService,
      tronWebFactory: mockTronWebFactory as unknown as TronWebFactory,
      snapClient: mockSnapClient as unknown as SnapClient,
      stakingService: mockStakingService as unknown as StakingService,
      confirmationHandler:
        mockConfirmationHandler as unknown as ConfirmationHandler,
      transactionsService:
        mockTransactionsService as unknown as TransactionsService,
      transactionExpirationRefresherService:
        mockTransactionExpirationRefresherService as unknown as TransactionExpirationRefresherService,
      analyticsService: mockAnalyticsService as unknown as AnalyticsService,
      ...overrides,
    });

  const handler = createHandler();

  return await testFunction({
    handler,
    createHandler,
    mockAccountsService,
    mockAssetsService,
    mockSendService,
    mockFeeCalculatorService,
    mockTronWebFactory,
    mockTronWeb,
    mockConfirmationHandler,
    mockTransactionExpirationRefresherService,
    mockTransactionsService,
    mockStakingService,
    mockSnapClient,
    mockAnalyticsService,
  });
}

describe('ClientRequestHandler', () => {
  describe('computeFee', () => {
    const TEST_TRANSACTION_BASE64 =
      'CgK0FiII40phBu42/OZAkJyY96YzWrADCB8SqwMKMXR5cGUuZ29vZ2xlYXBpcy5jb20vcHJvdG9jb2wuVHJpZ2dlclNtYXJ0Q29udHJhY3QS9QIKFUEU0B62M0bakw7g2jDVhRrBTODEeRIVQZlGn9WqCM/oNjlc6ZPA69Vn4sFPIsQCnd+TuwAAAAAAAAAAAAAAAKYU+AO2/XgJhqQseOycf3fm3tE8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC+vCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAnq6OQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAF1RSWHxzeWtuZjl8MC41fGJyaWRnZXJzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACJUQnNGcUttbVJ5WWNuWUphOFlEeFk1ZDJKQVJhSGVxdUJKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcLzdlPemMw==';

    const createBlock = ({
      number,
      timestamp,
      hashSegment = '1122334455667788',
    }: {
      number: number;
      timestamp: number;
      hashSegment?: string;
    }): {
      blockID: string;
      block_header: { raw_data: { number: number; timestamp: number } };
    } => ({
      blockID: `${'0'.repeat(16)}${hashSegment}${'f'.repeat(32)}`,

      block_header: {
        raw_data: {
          number,
          timestamp,
        },
      },
    });

    const getRefBlockBytes = (number: number): string =>
      number.toString(16).slice(-4).padStart(4, '0');

    async function withComputeFeeHandler<ReturnValue>(
      testFunction: WithClientRequestHandlerCallback<ReturnValue>,
    ): Promise<ReturnValue> {
      return withClientRequestHandler(async (setup) => {
        setup.mockTronWeb.trx.getCurrentBlock.mockResolvedValue(
          createBlock({ number: 200_000, timestamp: Date.now() }),
        );
        return testFunction(setup);
      });
    }

    describe('when called with valid parameters from external dapp', () => {
      it('signs and sends a transaction with the default feeLimit', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, ...mocks } = setup;
          const { mockAccountsService, mockSnapClient, mockTronWeb } = mocks;
          const scope = Network.Mainnet;
          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignAndSendTransaction,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });

          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          });

          const mockRawData = {
            contract: [
              {
                type: 'TriggerSmartContract',
                parameter: {
                  value: {
                    owner_address: TronWeb.address.toHex(
                      'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
                    ),
                  },
                },
              },
            ],
          };
          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            mockRawData,
          );

          const signedTransaction = {
            txID: 'test-tx-id',

            raw_data: mockRawData,

            raw_data_hex: 'test-hex',
            signature: ['test-signature'],
          };
          mockTronWeb.trx.sign.mockResolvedValue(signedTransaction);
          mockTronWeb.trx.sendRawTransaction.mockResolvedValue({
            result: true,
            txid: 'test-tx-id',
          });

          const result = await handler.handle(request);

          expect(result).toStrictEqual({
            transactionId: 'test-tx-id',
          });

          // Verify the default feeLimit was set on rawData before signing
          expect(mockRawData).toHaveProperty('fee_limit', FEE_LIMIT);
          expect(mockTronWeb.utils.transaction.txJsonToPb).toHaveBeenCalledWith(
            expect.objectContaining({
              raw_data: expect.objectContaining({
                fee_limit: FEE_LIMIT,
              }),
            }),
          );
          expect(
            mockTronWeb.utils.transaction.txPbToRawDataHex,
          ).toHaveBeenCalled();
          expect(mockTronWeb.trx.sign).toHaveBeenCalled();
          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.TrackTransaction,
            params: {
              txId: 'test-tx-id',
              scope,
              accountIds: [TEST_ACCOUNT_ID],
              attempt: 0,
              transactionType: TransactionType.Unknown,
            },
            duration: TRACK_TX_INTERVAL,
          });
        }));

      it('refreshes stale transaction metadata before signing and sending an external transaction', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, createHandler, ...mocks } = setup;
          const { mockAccountsService, mockTronWeb, mockTronWebFactory } =
            mocks;
          const currentTimestamp = Date.now();
          const currentBlock = createBlock({
            number: 200_000,
            timestamp: currentTimestamp,
            hashSegment: '0011223344556677',
          });
          const scope = Network.Mainnet;
          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignAndSendTransaction,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });
          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          });

          const mockRawData = {
            contract: [
              {
                type: 'TriggerSmartContract',
                parameter: {
                  value: {
                    owner_address: TronWeb.address.toHex(
                      'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
                    ),
                  },
                },
              },
            ],

            ref_block_bytes: '0000',

            ref_block_hash: '0000000000000000',
            expiration: currentTimestamp - 1,
            timestamp: currentTimestamp - 60_000,
          };
          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            mockRawData,
          );
          mockTronWeb.trx.getCurrentBlock.mockResolvedValue(currentBlock);
          mockTronWeb.trx.sign.mockImplementation(
            async (transaction: TronwebTypes.Transaction) => ({
              ...transaction,
              signature: ['test-signature'],
            }),
          );
          mockTronWeb.trx.sendRawTransaction.mockResolvedValue({
            result: true,
            txid: 'broadcast-tx-id',
          });
          const originalRawData = structuredClone(mockRawData);
          const refreshedHandler = createHandler({
            transactionExpirationRefresherService:
              new TransactionExpirationRefresherService({
                tronWebFactory: mockTronWebFactory as unknown as TronWebFactory,
              }),
          });

          await refreshedHandler.handle(request);

          const [signedTransaction] = mockTronWeb.trx.sign.mock.calls[0] as [
            TronwebTypes.SignedTransaction,
          ];
          expect(signedTransaction.raw_data).not.toBe(mockRawData);
          expect(signedTransaction.raw_data.ref_block_bytes).toBe(
            getRefBlockBytes(200_000),
          );
          expect(signedTransaction.raw_data.ref_block_hash).toBe(
            '0011223344556677',
          );
          expect(signedTransaction.raw_data.expiration).toBe(
            currentTimestamp + 60_000,
          );
          expect(signedTransaction.raw_data.timestamp).toBe(currentTimestamp);
          expect(signedTransaction.raw_data_hex).toBe('1234567890abcdef');
          expect(signedTransaction.txID).toBe('mock-tx-id');
          expect(mockRawData.ref_block_bytes).toBe(
            originalRawData.ref_block_bytes,
          );
          expect(mockRawData.ref_block_hash).toBe(
            originalRawData.ref_block_hash,
          );
          expect(mockRawData.expiration).toBe(originalRawData.expiration);
          expect(mockRawData.timestamp).toBe(originalRawData.timestamp);
        }));

      it('signs the external transaction returned by the injected expiration refresher', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, ...mocks } = setup;
          const {
            mockAccountsService,
            mockTransactionExpirationRefresherService,
            mockTronWeb,
          } = mocks;
          const scope = Network.Mainnet;
          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignAndSendTransaction,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });
          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          });

          const mockRawData = {
            contract: [
              {
                type: 'TriggerSmartContract',
                parameter: {
                  value: {
                    owner_address: TronWeb.address.toHex(
                      'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
                    ),
                  },
                },
              },
            ],
          };
          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            mockRawData,
          );
          const freshTransaction = {
            visible: false,
            txID: 'fresh-tx-id',
            raw_data: mockRawData,
            raw_data_hex: 'fresh-raw-data-hex',
          };
          mockTransactionExpirationRefresherService.ensureFreshMetadata.mockResolvedValue(
            freshTransaction,
          );
          mockTronWeb.trx.sign.mockImplementation(
            async (transaction: TronwebTypes.Transaction) => ({
              ...transaction,
              signature: ['test-signature'],
            }),
          );
          mockTronWeb.trx.sendRawTransaction.mockResolvedValue({
            result: true,
            txid: 'broadcast-tx-id',
          });

          await handler.handle(request);

          expect(
            mockTransactionExpirationRefresherService.ensureFreshMetadata,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              scope,
              transaction: expect.objectContaining({
                txID: expect.any(String),

                raw_data: mockRawData,
              }),
            }),
          );
          expect(mockTronWeb.trx.sign).toHaveBeenCalledWith(freshTransaction);
        }));

      it('computes fee breakdown for TRC20 transfer transaction', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, ...mocks } = setup;
          const {
            mockAccountsService,
            mockFeeCalculatorService,
            mockTronWeb,
            mockTronWebFactory,
          } = mocks;
          const scope = Network.Shasta;
          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.ComputeFee,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
              },
            },
          };

          // Mock account lookup
          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });

          // Mock keypair derivation
          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
          });

          // Mock transaction deserialization
          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            {
              contract: [
                {
                  type: 'TriggerSmartContract',
                  parameter: {
                    type_url:
                      'type.googleapis.com/protocol.TriggerSmartContract',
                    value: {
                      owner_address:
                        '41045d01eb63374da930ee0da30d58516ac14ce04c79',

                      contract_address:
                        '419946f55aa08cfe8363959ce9930ebd567e2c14f',
                      data: 'a9059cbb000000000000000000000000a614f803b6fd780986a42c78ec9c7f77e6ded13c0000000000000000000000000000000000000000000000000000000000000000',
                    },
                  },
                },
              ],
            },
          );

          // Mock transaction signing
          const signedTransaction = {
            txID: 'test-tx-id',

            raw_data: {
              contract: [
                {
                  type: 'TriggerSmartContract',
                  parameter: {
                    value: {
                      owner_address:
                        '41045d01eb63374da930ee0da30d58516ac14ce04c79',

                      contract_address:
                        '419946f55aa08cfe8363959ce9930ebd567e2c14f',
                      data: 'a9059cbb',
                    },
                  },
                },
              ],
            },

            raw_data_hex: 'test-hex',
            signature: ['test-signature'],
          };
          mockTronWeb.trx.sign.mockResolvedValue(signedTransaction);

          // Mock fee calculation result
          const fees = [
            {
              type: FeeType.Base,
              asset: {
                unit: Networks[scope].nativeToken.symbol,
                type: Networks[scope].nativeToken.id,
                amount: '0',
                fungible: true as const,
              },
            },
          ];
          mockFeeCalculatorService.computeFee.mockResolvedValue({
            fees,
            resources: { energy: '65000', bandwidth: '345' },
          });

          // Execute
          const result = await handler.handle(request);

          // Verify - no signing needed for fee computation
          expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
            TEST_ACCOUNT_ID,
          );
          // deriveTronKeypair is NOT called - no private key needed for fee computation
          expect(mockAccountsService.deriveTronKeypair).not.toHaveBeenCalled();
          expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(scope);
          expect(
            mockTronWeb.utils.deserializeTx.deserializeTransaction,
          ).toHaveBeenCalledWith('TriggerSmartContract', expect.any(String));
          // trx.sign is NOT called - fee computation uses unsigned transactions
          expect(mockTronWeb.trx.sign).not.toHaveBeenCalled();
          // computeFee receives unsigned transaction (no signature field)
          expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
            scope,
            transaction: expect.objectContaining({
              txID: expect.any(String),

              raw_data: expect.any(Object),

              raw_data_hex: expect.any(String),
              visible: false,
            }),
            feeLimit: FALLBACK_FEE,
          });
          expect(result).toStrictEqual(fees);
        }));

      it('computes fee for native TRX transfer', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, ...mocks } = setup;
          const { mockAccountsService, mockFeeCalculatorService, mockTronWeb } =
            mocks;
          const scope = Network.Mainnet;
          const request = {
            jsonrpc: '2.0' as const,
            id: '2',
            method: ClientRequestMethod.ComputeFee,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: true,
                type: 'TransferContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });

          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
          });

          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            {
              contract: [
                {
                  type: 'TransferContract',
                  parameter: {
                    type_url: 'type.googleapis.com/protocol.TransferContract',
                    value: {
                      owner_address:
                        '41045d01eb63374da930ee0da30d58516ac14ce04c79',

                      to_address: '419946f55aa08cfe8363959ce9930ebd567e2c14f',
                      amount: 1000000,
                    },
                  },
                },
              ],
            },
          );

          const signedTransaction = {
            txID: 'test-tx-id-2',

            raw_data: {
              contract: [
                {
                  type: 'TransferContract',
                  parameter: {
                    value: {
                      owner_address:
                        '41045d01eb63374da930ee0da30d58516ac14ce04c79',

                      to_address: '419946f55aa08cfe8363959ce9930ebd567e2c14f',
                      amount: 1000000,
                    },
                  },
                },
              ],
            },

            raw_data_hex: 'test-hex-2',
            signature: ['test-signature-2'],
          };
          mockTronWeb.trx.sign.mockResolvedValue(signedTransaction);

          // Native transfer only uses bandwidth
          const fees = [
            {
              type: FeeType.Base,
              asset: {
                unit: Networks[scope].nativeToken.symbol,
                type: Networks[scope].nativeToken.id,
                amount: '0',
                fungible: true as const,
              },
            },
          ];
          mockFeeCalculatorService.computeFee.mockResolvedValue({
            fees,
            resources: { energy: '0', bandwidth: '268' },
          });

          const result = await handler.handle(request);

          expect(result).toStrictEqual(fees);
          // computeFee receives unsigned transaction (no signature field)
          expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
            scope,
            transaction: expect.objectContaining({
              txID: expect.any(String),

              raw_data: expect.any(Object),

              raw_data_hex: expect.any(String),
            }),
            feeLimit: FALLBACK_FEE,
          });
        }));

      it('handles account with no available resources', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, ...mocks } = setup;
          const { mockAccountsService, mockFeeCalculatorService, mockTronWeb } =
            mocks;
          const scope = Network.Nile;
          const request = {
            jsonrpc: '2.0' as const,
            id: '3',
            method: ClientRequestMethod.ComputeFee,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            entropySource: 'test-entropy',
            derivationPath: [],
          });

          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
          });

          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            {
              contract: [
                {
                  type: 'TriggerSmartContract',
                  parameter: {
                    type_url:
                      'type.googleapis.com/protocol.TriggerSmartContract',
                    value: {
                      owner_address:
                        '41045d01eb63374da930ee0da30d58516ac14ce04c79',

                      contract_address:
                        '419946f55aa08cfe8363959ce9930ebd567e2c14f',
                    },
                  },
                },
              ],
            },
          );
          mockTronWeb.trx.sign.mockResolvedValue({
            txID: 'test-tx-id-3',

            raw_data: {},

            raw_data_hex: 'test-hex-3',
            signature: [],
          });

          const fees = [
            {
              type: FeeType.Base,
              asset: {
                unit: Networks[scope].nativeToken.symbol,
                type: Networks[scope].nativeToken.id,
                amount: '13.5',
                fungible: true as const,
              },
            },
          ];
          mockFeeCalculatorService.computeFee.mockResolvedValue({
            fees,
            resources: { energy: '0', bandwidth: '0' },
          });

          const result = await handler.handle(request);

          expect(result).toStrictEqual(fees);
          expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
            scope,
            transaction: expect.any(Object),
            feeLimit: FALLBACK_FEE,
          });
        }));
    });

    describe('when called with invalid parameters', () => {
      it('throws InvalidParamsError for missing accountId', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler } = setup;
          const request = {
            jsonrpc: '2.0' as const,
            id: '4',
            method: ClientRequestMethod.ComputeFee,
            params: {
              transaction: TEST_TRANSACTION_BASE64,
              scope: Network.Shasta,
              options: {
                visible: false,
                type: 'TransferContract',
              },
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        }));

      it('throws InvalidParamsError for invalid transaction format', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler } = setup;
          const request = {
            jsonrpc: '2.0' as const,
            id: '5',
            method: ClientRequestMethod.ComputeFee,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: 'not-valid-base64!!!',
              scope: Network.Shasta,
              options: {
                visible: false,
                type: 'TransferContract',
              },
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        }));

      it('throws error when account not found', async () =>
        withComputeFeeHandler(async (setup) => {
          const { handler, mockAccountsService } = setup;
          const request = {
            jsonrpc: '2.0' as const,
            id: '6',
            method: ClientRequestMethod.ComputeFee,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope: Network.Shasta,
              options: {
                visible: false,
                type: 'TransferContract',
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockRejectedValue(
            new Error('Account not found'),
          );

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Account not found');
        }));
    });
  });

  describe('signRewardsMessage', () => {
    const TEST_ADDRESS = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const TEST_PRIVATE_KEY = 'test-private-key';

    /**
     * Helper function to convert a utf8 string to base64.
     *
     * @param utf8 - The utf8 string to convert.
     * @returns The base64 encoded string.
     */
    const utf8ToBase64 = (utf8: string): string => {
      return Buffer.from(utf8, 'utf8').toString('base64');
    };

    describe('when called with valid parameters', () => {
      it('signs a rewards message and returns the signature', async () => {
        await withClientRequestHandler(
          async ({
            handler,
            mockAccountsService,
            mockTronWeb,
            mockTronWebFactory,
          }) => {
            const mockTimestamp = 1736660000;
            const message = utf8ToBase64(
              `rewards,${TEST_ADDRESS},${mockTimestamp}`,
            );
            const mockSignature = '0x1234567890abcdef';

            const request = {
              jsonrpc: '2.0' as const,
              id: '1',
              method: ClientRequestMethod.SignRewardsMessage,
              params: {
                accountId: TEST_ACCOUNT_ID,
                message,
              },
            };

            // Mock account lookup
            mockAccountsService.findById.mockResolvedValue({
              id: TEST_ACCOUNT_ID,
              address: TEST_ADDRESS,
              entropySource: 'test-entropy',
              derivationPath: [],
            });

            // Mock keypair derivation
            mockAccountsService.deriveTronKeypair.mockResolvedValue({
              privateKeyHex: TEST_PRIVATE_KEY,
            });

            // Mock message signing
            mockTronWeb.trx.signMessageV2.mockReturnValue(mockSignature);

            const result = await handler.handle(request);

            expect(mockAccountsService.findById).toHaveBeenCalledWith(
              TEST_ACCOUNT_ID,
            );
            expect(mockAccountsService.deriveTronKeypair).toHaveBeenCalledWith({
              entropySource: 'test-entropy',
              derivationPath: [],
            });
            expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(
              Network.Mainnet,
              TEST_PRIVATE_KEY,
            );
            expect(mockTronWeb.trx.signMessageV2).toHaveBeenCalledWith(
              `rewards,${TEST_ADDRESS},${mockTimestamp}`,
              TEST_PRIVATE_KEY,
            );
            expect(result).toStrictEqual({
              signature: mockSignature,
              signedMessage: message,
              signatureType: 'secp256k1',
            });
          },
        );
      });

      it('throws when the message address differs from the signing account', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService }) => {
            const mockTimestamp = 1736660000;
            const differentAddress = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
            const message = utf8ToBase64(
              `rewards,${differentAddress},${mockTimestamp}`,
            );

            mockAccountsService.findById.mockResolvedValue({
              id: TEST_ACCOUNT_ID,
              address: TEST_ADDRESS,
              entropySource: 'test-entropy',
              derivationPath: [],
            });

            await expect(
              handler.handle({
                jsonrpc: '2.0' as const,
                id: '1',
                method: ClientRequestMethod.SignRewardsMessage,
                params: { accountId: TEST_ACCOUNT_ID, message },
              }),
            ).rejects.toThrow('does not match signing account address');
          },
        );
      });
    });

    describe('when called with invalid parameters', () => {
      it('throws error when message does not start with "rewards,"', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const invalidMessage = utf8ToBase64('invalid-message');

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message: invalidMessage,
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });

      it('throws error when account is not found', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService }) => {
            const mockTimestamp = 1736660000;
            const message = utf8ToBase64(
              `rewards,${TEST_ADDRESS},${mockTimestamp}`,
            );

            const request = {
              jsonrpc: '2.0' as const,
              id: '1',
              method: ClientRequestMethod.SignRewardsMessage,
              params: {
                accountId: TEST_ACCOUNT_ID,
                message,
              },
            };

            mockAccountsService.findById.mockResolvedValue(null);

            await expect(
              handler.handle(request as JsonRpcRequest),
            ).rejects.toThrow('Account not found');
          },
        );
      });

      it('throws error when address in message does not match signing account', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const mockTimestamp = 1736660000;
          // Use a different address - validation will catch invalid addresses
          const differentAddress = 'invalid-address';
          const message = utf8ToBase64(
            `rewards,${differentAddress},${mockTimestamp}`,
          );

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message,
            },
          };

          // The validation struct will catch the invalid address format
          // before we can compare it to the signing account address
          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });

      it('throws error when message has invalid format', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const invalidMessage = utf8ToBase64('rewards,invalid');

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message: invalidMessage,
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });

      it('throws error when timestamp is invalid', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const invalidMessage = utf8ToBase64(
            `rewards,${TEST_ADDRESS},invalid-timestamp`,
          );

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message: invalidMessage,
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });

      it('rejects a fractional timestamp', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const invalidMessage = utf8ToBase64(
            `rewards,${TEST_ADDRESS},1736660000.5`,
          );

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message: invalidMessage,
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });

      it('rejects a zero timestamp', async () => {
        await withClientRequestHandler(async ({ handler }) => {
          const invalidMessage = utf8ToBase64(`rewards,${TEST_ADDRESS},0`);

          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignRewardsMessage,
            params: {
              accountId: TEST_ACCOUNT_ID,
              message: invalidMessage,
            },
          };

          await expect(
            handler.handle(request as JsonRpcRequest),
          ).rejects.toThrow('Invalid method parameter(s)');
        });
      });
    });
  });

  describe('signProofOfOwnership', () => {
    const TEST_ADDRESS = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
    const TEST_PRIVATE_KEY = 'test-private-key';
    const TEST_NONCE = 'a1b2c3d4e5f6789012345678';

    const buildProofMessage = (
      address: string = TEST_ADDRESS,
      nonce: string = TEST_NONCE,
    ): string => `metamask:proof-of-ownership:${nonce}:${address}`;

    const buildRequest = (
      message: string,
      accountId: string = TEST_ACCOUNT_ID,
    ): JsonRpcRequest => ({
      jsonrpc: '2.0' as const,
      id: '1',
      method: ClientRequestMethod.SignProofOfOwnership,
      params: { accountId, message },
    });

    it('signs the proof message and returns the signature', async () => {
      await withClientRequestHandler(
        async ({
          handler,
          mockAccountsService,
          mockTronWeb,
          mockTronWebFactory,
        }) => {
          const mockSignature = '0xdeadbeef';

          mockAccountsService.findById.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: TEST_ADDRESS,
            entropySource: 'test-entropy',
            derivationPath: [],
          });
          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: TEST_PRIVATE_KEY,
          });
          mockTronWeb.trx.signMessageV2.mockReturnValue(mockSignature);

          const message = buildProofMessage();
          const result = await handler.handle(buildRequest(message));

          expect(mockAccountsService.findById).toHaveBeenCalledWith(
            TEST_ACCOUNT_ID,
          );
          expect(mockAccountsService.deriveTronKeypair).toHaveBeenCalledWith({
            entropySource: 'test-entropy',
            derivationPath: [],
          });
          expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(
            Network.Mainnet,
            TEST_PRIVATE_KEY,
          );
          expect(mockTronWeb.trx.signMessageV2).toHaveBeenCalledWith(
            message,
            TEST_PRIVATE_KEY,
          );
          expect(result).toStrictEqual({ signature: mockSignature });
        },
      );
    });

    it('accepts a nonce that contains colons (splits on the last ":")', async () => {
      await withClientRequestHandler(
        async ({ handler, mockAccountsService, mockTronWeb }) => {
          const mockSignature = '0xdeadbeef';
          mockAccountsService.findById.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: TEST_ADDRESS,
            entropySource: 'test-entropy',
            derivationPath: [],
          });
          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: TEST_PRIVATE_KEY,
          });
          mockTronWeb.trx.signMessageV2.mockReturnValue(mockSignature);

          const message = buildProofMessage(TEST_ADDRESS, 'ns:abc:123');
          const result = await handler.handle(buildRequest(message));

          expect(mockTronWeb.trx.signMessageV2).toHaveBeenCalledWith(
            message,
            TEST_PRIVATE_KEY,
          );
          expect(result).toStrictEqual({ signature: mockSignature });
        },
      );
    });

    it('throws when the message does not start with the proof prefix', async () => {
      await withClientRequestHandler(async ({ handler }) => {
        await expect(
          handler.handle(buildRequest(`rewards,${TEST_ADDRESS},1736660000`)),
        ).rejects.toThrow('Invalid method parameter(s)');
      });
    });

    it('throws when the message has an invalid Tron address', async () => {
      await withClientRequestHandler(async ({ handler }) => {
        const message = buildProofMessage('invalid-address');
        await expect(handler.handle(buildRequest(message))).rejects.toThrow(
          'Invalid method parameter(s)',
        );
      });
    });

    it('throws when the account is not found', async () => {
      await withClientRequestHandler(
        async ({ handler, mockAccountsService }) => {
          mockAccountsService.findById.mockResolvedValue(null);

          await expect(
            handler.handle(buildRequest(buildProofMessage())),
          ).rejects.toThrow('Account not found');
        },
      );
    });

    it('throws when the address in the message does not match the signing account', async () => {
      await withClientRequestHandler(
        async ({ handler, mockAccountsService }) => {
          const otherAddress = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
          mockAccountsService.findById.mockResolvedValue({
            id: TEST_ACCOUNT_ID,
            address: TEST_ADDRESS,
            entropySource: 'test-entropy',
            derivationPath: [],
          });

          await expect(
            handler.handle(buildRequest(buildProofMessage(otherAddress))),
          ).rejects.toThrow('does not match signing account address');
        },
      );
    });

    describe('signProofOfOwnershipBatch', () => {
      const TEST_ACCOUNT_ID_2 = '123e4567-e89b-42d3-a456-426614174001';
      const TEST_ADDRESS_2 = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';

      const buildBatchRequest = (
        items: { accountId: string; message: string }[],
      ): JsonRpcRequest => ({
        jsonrpc: '2.0' as const,
        id: '1',
        method: ClientRequestMethod.SignProofOfOwnershipBatch,
        params: { items },
      });

      const account1: TronKeyringAccount = {
        id: TEST_ACCOUNT_ID,
        address: TEST_ADDRESS,
        entropySource: 'test-entropy',
        derivationPath: "m/44'/195'/0'/0/0",
        index: 0,
        type: TrxAccountType.Eoa,
        scopes: [Network.Mainnet],
        options: {},
        methods: ['signMessage', 'signTransaction'],
      };
      const account2: TronKeyringAccount = {
        id: TEST_ACCOUNT_ID_2,
        address: TEST_ADDRESS_2,
        entropySource: 'test-entropy',
        derivationPath: "m/44'/195'/0'/0/1",
        index: 1,
        type: TrxAccountType.Eoa,
        scopes: [Network.Mainnet],
        options: {},
        methods: ['signMessage', 'signTransaction'],
      };

      it('signs a batch and returns signatures in input order', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService, mockTronWeb }) => {
            const message1 = buildProofMessage(TEST_ADDRESS);
            const message2 = buildProofMessage(TEST_ADDRESS_2);
            mockAccountsService.findByIds.mockResolvedValue([
              account2,
              account1,
            ]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-1',
                address: TEST_ADDRESS,
              },
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-2',
                address: TEST_ADDRESS_2,
              },
            ]);
            mockTronWeb.trx.signMessageV2
              .mockReturnValueOnce('0xsignature1')
              .mockReturnValueOnce('0xsignature2');

            const result = await handler.handle(
              buildBatchRequest([
                { accountId: TEST_ACCOUNT_ID, message: message1 },
                { accountId: TEST_ACCOUNT_ID_2, message: message2 },
              ]),
            );

            expect(mockAccountsService.findByIds).toHaveBeenCalledWith([
              TEST_ACCOUNT_ID,
              TEST_ACCOUNT_ID_2,
            ]);
            expect(mockAccountsService.deriveTronKeypairs).toHaveBeenCalledWith(
              [account1, account2],
            );
            expect(mockTronWeb.trx.signMessageV2).toHaveBeenNthCalledWith(
              1,
              message1,
              'private-key-1',
            );
            expect(mockTronWeb.trx.signMessageV2).toHaveBeenNthCalledWith(
              2,
              message2,
              'private-key-2',
            );
            expect(result).toStrictEqual({
              results: [
                { accountId: TEST_ACCOUNT_ID, signature: '0xsignature1' },
                { accountId: TEST_ACCOUNT_ID_2, signature: '0xsignature2' },
              ],
            });
          },
        );
      });

      it('matches requested account IDs case-insensitively', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService, mockTronWeb }) => {
            const message = buildProofMessage(TEST_ADDRESS);
            const requestedAccountId = TEST_ACCOUNT_ID.toUpperCase();
            mockAccountsService.findByIds.mockResolvedValue([account1]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-1',
                address: TEST_ADDRESS,
              },
            ]);
            mockTronWeb.trx.signMessageV2.mockReturnValue('0xsignature1');

            const result = await handler.handle(
              buildBatchRequest([{ accountId: requestedAccountId, message }]),
            );

            expect(mockAccountsService.findByIds).toHaveBeenCalledWith([
              requestedAccountId,
            ]);
            expect(mockAccountsService.deriveTronKeypairs).toHaveBeenCalledWith(
              [account1],
            );
            expect(result).toStrictEqual({
              results: [
                { accountId: requestedAccountId, signature: '0xsignature1' },
              ],
            });
          },
        );
      });

      it('returns item-level errors for missing accounts and address mismatches', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService, mockTronWeb }) => {
            const missingAccountId = '123e4567-e89b-42d3-a456-426614174099';
            const validMessage = buildProofMessage(TEST_ADDRESS);
            const mismatchedMessage = buildProofMessage(TEST_ADDRESS_2);
            mockAccountsService.findByIds.mockResolvedValue([account1]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-1',
                address: TEST_ADDRESS,
              },
            ]);
            mockTronWeb.trx.signMessageV2.mockReturnValue('0xsignature1');

            const result = await handler.handle(
              buildBatchRequest([
                { accountId: TEST_ACCOUNT_ID, message: validMessage },
                { accountId: missingAccountId, message: validMessage },
                { accountId: TEST_ACCOUNT_ID, message: mismatchedMessage },
              ]),
            );

            expect(
              mockAccountsService.deriveTronKeypairs,
            ).toHaveBeenCalledTimes(1);
            expect(result).toStrictEqual({
              results: [
                { accountId: TEST_ACCOUNT_ID, signature: '0xsignature1' },
                {
                  accountId: missingAccountId,
                  error: `Account not found: ${missingAccountId}`,
                },
                {
                  accountId: TEST_ACCOUNT_ID,
                  error: `Address in proof-of-ownership message (${TEST_ADDRESS_2}) does not match signing account address (${TEST_ADDRESS})`,
                },
              ],
            });
          },
        );
      });

      it('returns an item-level error when the proof message cannot be parsed', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService }) => {
            mockAccountsService.findByIds.mockResolvedValue([account1]);

            const result = await handler.handle(
              buildBatchRequest([
                {
                  accountId: TEST_ACCOUNT_ID,
                  message: buildProofMessage('invalid-address'),
                },
              ]),
            );

            expect(result).toStrictEqual({
              results: [
                {
                  accountId: TEST_ACCOUNT_ID,
                  error: 'Invalid Tron address in proof-of-ownership message',
                },
              ],
            });
          },
        );
      });

      it('returns item-level errors from batch key derivation', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService }) => {
            const message = buildProofMessage(TEST_ADDRESS);
            mockAccountsService.findByIds.mockResolvedValue([account1]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              { error: 'Unable to derive private key' },
            ]);

            const result = await handler.handle(
              buildBatchRequest([{ accountId: TEST_ACCOUNT_ID, message }]),
            );

            expect(result).toStrictEqual({
              results: [
                {
                  accountId: TEST_ACCOUNT_ID,
                  error: 'Unable to derive private key',
                },
              ],
            });
          },
        );
      });

      it('returns a generic item-level error when signing throws', async () => {
        await withClientRequestHandler(
          async ({ handler, mockAccountsService, mockTronWeb }) => {
            const message = buildProofMessage(TEST_ADDRESS);
            mockAccountsService.findByIds.mockResolvedValue([account1]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-1',
                address: TEST_ADDRESS,
              },
            ]);
            mockTronWeb.trx.signMessageV2.mockImplementation(() => {
              throw new Error(`Private key leaked: ${TEST_PRIVATE_KEY}`);
            });

            const result = await handler.handle(
              buildBatchRequest([{ accountId: TEST_ACCOUNT_ID, message }]),
            );

            expect(result).toStrictEqual({
              results: [
                {
                  accountId: TEST_ACCOUNT_ID,
                  error: 'Failed to sign message',
                },
              ],
            });
          },
        );
      });

      it('returns an item-level error when the derived address does not match the account', async () => {
        await withClientRequestHandler(
          async ({
            handler,
            mockAccountsService,
            mockTronWeb,
            mockTronWebFactory,
          }) => {
            const message = buildProofMessage(TEST_ADDRESS);
            mockAccountsService.findByIds.mockResolvedValue([account1]);
            mockAccountsService.deriveTronKeypairs.mockResolvedValue([
              {
                privateKeyBytes: new Uint8Array(),
                publicKeyBytes: new Uint8Array(),
                privateKeyHex: 'private-key-1',
                address: TEST_ADDRESS_2,
              },
            ]);

            const result = await handler.handle(
              buildBatchRequest([{ accountId: TEST_ACCOUNT_ID, message }]),
            );

            expect(mockTronWebFactory.createClient).not.toHaveBeenCalled();
            expect(mockTronWeb.trx.signMessageV2).not.toHaveBeenCalled();
            expect(result).toStrictEqual({
              results: [
                {
                  accountId: TEST_ACCOUNT_ID,
                  error: `Derived address (${TEST_ADDRESS_2}) does not match signing account address (${TEST_ADDRESS})`,
                },
              ],
            });
          },
        );
      });
    });
  });
});

describe('ClientRequestHandler - signAndSendTransaction', () => {
  const TEST_TRANSACTION_BASE64 =
    'CgK0FiII40phBu42/OZAkJyY96YzWrADCB8SqwMKMXR5cGUuZ29vZ2xlYXBpcy5jb20vcHJvdG9jb2wuVHJpZ2dlclNtYXJ0Q29udHJhY3QS9QIKFUEU0B62M0bakw7g2jDVhRrBTODEeRIVQZlGn9WqCM/oNjlc6ZPA69Vn4sFPIsQCnd+TuwAAAAAAAAAAAAAAAKYU+AO2/XgJhqQseOycf3fm3tE8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC+vCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAnq6OQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAF1RSWHxzeWtuZjl8MC41fGJyaWRnZXJzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACJUQnNGcUttbVJ5WWNuWUphOFlEeFk1ZDJKQVJhSGVxdUJKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcLzdlPemMw==';
  const CORRECT_OWNER_ADDRESS_HEX =
    '41458437be39f3a8bfdbfee7bef93e2c5f632ceff4';
  const WRONG_OWNER_ADDRESS_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const CORRECT_OWNER_ADDRESS_BASE58 = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
  const transactionId = 'mock-tx-id';

  it('rejects signAndSendTransaction when owner_address does not match the signer', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockTronWeb }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: CORRECT_OWNER_ADDRESS_BASE58,
          entropySource: 'test-entropy',
          derivationPath: [],
        });

        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
        });

        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: WRONG_OWNER_ADDRESS_HEX,
                },
              },
            },
          ],
        });

        await expect(handler.handle(request as JsonRpcRequest)).rejects.toThrow(
          `Transaction owner_address (${TronWeb.address.fromHex(
            WRONG_OWNER_ADDRESS_HEX,
          )}) does not match derived signer address (${CORRECT_OWNER_ADDRESS_BASE58})`,
        );
      },
    );
  });

  it('accepts signAndSendTransaction when owner_address matches the signer', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockTronWeb }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: CORRECT_OWNER_ADDRESS_BASE58,
          entropySource: 'test-entropy',
          derivationPath: [],
        });

        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
        });

        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: CORRECT_OWNER_ADDRESS_HEX,
                },
              },
            },
          ],
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ transactionId });
      },
    );
  });

  it('throws when the broadcast fails', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockTronWeb,
        mockTransactionsService,
      }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount({
            address: CORRECT_OWNER_ADDRESS_BASE58,
            type: 'tron:eoa',
            scopes: [scope],
          }),
        );
        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
        });
        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: { owner_address: CORRECT_OWNER_ADDRESS_HEX },
              },
            },
          ],
        });
        mockTronWeb.trx.sendRawTransaction.mockResolvedValue({
          result: false,
          code: 'OTHER',
          message: 'boom',
        });

        await expect(handler.handle(request)).rejects.toThrow(
          'Failed to send transaction: boom',
        );
        expect(mockTransactionsService.save).not.toHaveBeenCalled();
      },
    );
  });

  it('signs once and retries the same signed client transaction on a transient broadcast failure', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockTronWeb,
        mockTronWebFactory,
      }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };
        const signedTransaction = { signature: ['test-signature'] };
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount({
            address: CORRECT_OWNER_ADDRESS_BASE58,
            type: 'tron:eoa',
            scopes: [scope],
          }),
        );
        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
        });
        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: { owner_address: CORRECT_OWNER_ADDRESS_HEX },
              },
            },
          ],
        });
        mockTronWeb.trx.sign.mockReturnValue(signedTransaction);
        mockTronWebFactory.executeBroadcast.mockImplementation(
          async (_network: Network, operation: () => Promise<unknown>) => {
            try {
              return await operation();
            } catch {
              return operation();
            }
          },
        );
        mockTronWeb.trx.sendRawTransaction
          .mockRejectedValueOnce(
            Object.assign(new Error('unavailable'), {
              response: { status: 503 },
            }),
          )
          .mockResolvedValue({ result: true, txid: transactionId });

        await handler.handle(request);

        expect(mockTronWeb.trx.sign).toHaveBeenCalledTimes(1);
        expect(mockTronWeb.trx.sendRawTransaction).toHaveBeenCalledTimes(2);
        expect(mockTronWeb.trx.sendRawTransaction).toHaveBeenNthCalledWith(
          1,
          signedTransaction,
        );
        expect(mockTronWeb.trx.sendRawTransaction).toHaveBeenNthCalledWith(
          2,
          signedTransaction,
        );
      },
    );
  });

  it('uses the signed transaction ID when a duplicate response omits it', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockSnapClient,
        mockTransactionsService,
        mockTronWeb,
      }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount({
            address: CORRECT_OWNER_ADDRESS_BASE58,
            type: 'tron:eoa',
            scopes: [scope],
          }),
        );
        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
        });
        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: { owner_address: CORRECT_OWNER_ADDRESS_HEX },
              },
            },
          ],
        });
        mockTronWeb.trx.sendRawTransaction.mockResolvedValue({
          code: 5,
          message: 'Transaction already exists',
          result: false,
        });

        const result = await handler.handle(request);
        const signedTransaction = mockTronWeb.trx.sign.mock.calls[0]?.[0] as {
          txID: string;
        };
        const signedTransactionId = signedTransaction.txID;

        expect(result).toStrictEqual({ transactionId: signedTransactionId });
        expect(mockTransactionsService.save).toHaveBeenCalledWith(
          expect.objectContaining({ id: signedTransactionId }),
        );
        expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            params: expect.objectContaining({ txId: signedTransactionId }),
          }),
        );
      },
    );
  });

  it('emits Transaction Submitted before scheduling the background tracker', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockTronWeb,
        mockAnalyticsService,
        mockSnapClient,
      }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount({
            type: 'tron:eoa',
            scopes: [scope],
          }),
        );

        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
          privateKeyBytes: new Uint8Array(),
          publicKeyBytes: new Uint8Array(),
        });

        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: CORRECT_OWNER_ADDRESS_HEX,
                },
              },
            },
          ],
        });

        await handler.handle(request);

        expect(
          mockAnalyticsService.trackTransactionSubmitted,
        ).toHaveBeenCalledWith({
          origin: DEFAULT_METAMASK_ORIGIN,
          accountType: 'tron:eoa',
          chainIdCaip: scope,
          transactionType: TransactionType.Unknown,
        });

        expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
          method: BackgroundEventMethod.TrackTransaction,
          params: {
            txId: transactionId,
            scope,
            accountIds: [TEST_ACCOUNT_ID],
            attempt: 0,
            transactionType: TransactionType.Unknown,
          },
          duration: TRACK_TX_INTERVAL,
        });

        expect(
          mockAnalyticsService.trackTransactionSubmitted.mock
            .invocationCallOrder[0] as number,
        ).toBeLessThan(
          mockSnapClient.scheduleBackgroundEvent.mock
            .invocationCallOrder[0] as number,
        );
      },
    );
  });

  it.each([
    [
      'a same-chain swap',
      'tron:728126428/slip44:195',
      'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      TransactionType.Swap,
    ],
    [
      'a cross-chain bridge',
      'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      TransactionType.BridgeSend,
    ],
  ])(
    'classifies the transaction as %s when swap asset ids are provided',
    async (_label, sourceAssetId, destAssetId, expectedType) => {
      await withClientRequestHandler(
        async ({
          handler,
          mockAccountsService,
          mockTronWeb,
          mockAnalyticsService,
          mockSnapClient,
        }) => {
          const scope = Network.Mainnet;
          const request = {
            jsonrpc: '2.0' as const,
            id: '1',
            method: ClientRequestMethod.SignAndSendTransaction,
            params: {
              accountId: TEST_ACCOUNT_ID,
              transaction: TEST_TRANSACTION_BASE64,
              scope,
              options: {
                visible: false,
                type: 'TriggerSmartContract',
                sourceAssetId,
                destAssetId,
              },
            },
          };

          mockAccountsService.findByIdOrThrow.mockResolvedValue(
            createMockExtendedKeyringAccount({
              type: 'tron:eoa',
              scopes: [scope],
            }),
          );

          mockAccountsService.deriveTronKeypair.mockResolvedValue({
            privateKeyHex: 'test-private-key',
            address: CORRECT_OWNER_ADDRESS_BASE58,
            privateKeyBytes: new Uint8Array(),
            publicKeyBytes: new Uint8Array(),
          });

          mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue(
            {
              contract: [
                {
                  type: 'TriggerSmartContract',
                  parameter: {
                    value: {
                      owner_address: CORRECT_OWNER_ADDRESS_HEX,
                    },
                  },
                },
              ],
            },
          );

          await handler.handle(request);

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith({
            origin: DEFAULT_METAMASK_ORIGIN,
            accountType: 'tron:eoa',
            chainIdCaip: scope,
            transactionType: expectedType,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.TrackTransaction,
            params: {
              txId: transactionId,
              scope,
              accountIds: [TEST_ACCOUNT_ID],
              attempt: 0,
              transactionType: expectedType,
            },
            duration: TRACK_TX_INTERVAL,
          });
        },
      );
    },
  );

  it('classifies a TRC20 transfer dApp call as send when no asset ids are provided', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockTronWeb,
        mockAnalyticsService,
      }) => {
        const scope = Network.Mainnet;
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.SignAndSendTransaction,
          params: {
            accountId: TEST_ACCOUNT_ID,
            transaction: TEST_TRANSACTION_BASE64,
            scope,
            options: {
              visible: false,
              type: 'TriggerSmartContract',
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount({
            type: 'tron:eoa',
            scopes: [scope],
          }),
        );

        mockAccountsService.deriveTronKeypair.mockResolvedValue({
          privateKeyHex: 'test-private-key',
          address: CORRECT_OWNER_ADDRESS_BASE58,
          privateKeyBytes: new Uint8Array(),
          publicKeyBytes: new Uint8Array(),
        });

        mockTronWeb.utils.deserializeTx.deserializeTransaction.mockReturnValue({
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: CORRECT_OWNER_ADDRESS_HEX,
                  data: 'a9059cbb000000000000000000000000a614f803b6fd780986a42c78ec9c7f77e6ded13c0000000000000000000000000000000000000000000000000000000000000000',
                },
              },
            },
          ],
        });

        await handler.handle(request);

        expect(
          mockAnalyticsService.trackTransactionSubmitted,
        ).toHaveBeenCalledWith({
          origin: DEFAULT_METAMASK_ORIGIN,
          accountType: 'tron:eoa',
          chainIdCaip: scope,
          transactionType: TransactionType.Send,
        });
      },
    );
  });
});

describe('ClientRequestHandler - onAmountInput', () => {
  const TEST_TO_ADDRESS = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
  const scope = Network.Mainnet;
  const nativeTokenId = Networks[scope].nativeToken.id;

  type OnAmountInputRequest = Infer<typeof OnAmountInputRequestStruct>;

  const mockAccount = createMockExtendedKeyringAccount({
    address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
    type: 'tron:eoa',
    options: {},
    methods: [],
    scopes: [scope],
    index: 0,
  });

  const createNativeAsset = (uiAmount: string): Asset =>
    createMockAsset({
      id: nativeTokenId,
      amount: uiAmount,
      chainId: scope,
      symbol: 'TRX',
      name: 'Tron',
      decimals: 6,
      type: 'native',
    });

  const createTokenAsset = (uiAmount: string): Asset =>
    createMockAsset({
      id: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      amount: uiAmount,
      chainId: scope,
      symbol: 'USDT',
      name: 'USDT',
      decimals: 6,
      type: 'trc20',
    });

  const createTrc10Asset = (uiAmount: string): Asset =>
    createMockAsset({
      id: 'tron:728126428/trc10:1002000',
      amount: uiAmount,
      chainId: scope,
      symbol: 'TRC10',
      name: 'TRC10',
      decimals: 6,
      type: 'trc10',
    });

  const createMockTransferTransaction =
    (): TronwebTypes.Transaction<TronwebTypes.TransferContract> => ({
      visible: false,
      txID: 'mock-tx-id',

      raw_data: {
        contract: [
          {
            type: 'TransferContract' as TronwebTypes.Transaction<TronwebTypes.TransferContract>['raw_data']['contract'][number]['type'],
            parameter: {
              type_url: 'type.googleapis.com/protocol.TransferContract',
              value: {
                owner_address: `41${'a'.repeat(40)}`,

                to_address: `41${'b'.repeat(40)}`,
                amount: 1000000,
              },
            },
          },
        ],

        ref_block_bytes: '0000',

        ref_block_hash: '0'.repeat(16),
        expiration: Date.now() + 60000,
        timestamp: Date.now(),
      },

      raw_data_hex: 'mock-hex',
    });

  it('requires the account to exist', async () => {
    await withClientRequestHandler(async ({ handler, mockAccountsService }) => {
      const request: OnAmountInputRequest = {
        jsonrpc: '2.0' as const,
        id: '1',
        method: ClientRequestMethod.OnAmountInput,
        params: {
          accountId: TEST_ACCOUNT_ID,
          assetId: nativeTokenId,
          value: '1',
        },
      };
      mockAccountsService.findById.mockResolvedValue(null);

      const result = await handler.handle(request);

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Required }],
      });
    });
  });

  it('estimates fees conservatively when toAddress is missing', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
          },
        };

        const mockAsset = createNativeAsset('100');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const builtTransaction = createMockTransferTransaction();
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(builtTransaction);
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ valid: true, errors: [] });
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: NULL_ADDRESS,
          asset: mockAsset,
          amount: new BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith(
          expect.objectContaining({ skipAccountActivation: true }),
        );
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: mockAccount.address,
        });
      },
    );
  });

  it('treats an empty toAddress as an unknown destination', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
            toAddress: '',
          },
        };

        const mockAsset = createNativeAsset('100');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(
          createMockTransferTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ valid: true, errors: [] });
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: NULL_ADDRESS,
          asset: mockAsset,
          amount: new BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith(
          expect.objectContaining({ skipAccountActivation: true }),
        );
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: mockAccount.address,
        });
      },
    );
  });

  it('returns insufficient balance to cover fee when toAddress is missing and the activation reserve cannot be covered', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '2',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '9',
          },
        };

        const mockAsset = createNativeAsset('10');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(
          createMockTransferTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        });
      },
    );
  });

  it('estimates the transfer fee without an activation reserve for TRC-20 when toAddress is missing', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const assetId =
          'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '3',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId,
            value: '50',
          },
        };

        const tokenAsset = createTokenAsset('50');
        const mockAssets: [Asset, Asset] = [
          tokenAsset,
          createNativeAsset('10'),
        ];
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(
          createMockTransferTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ valid: true, errors: [] });
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith(
          expect.objectContaining({
            toAddress: NULL_ADDRESS,
            asset: tokenAsset,
          }),
        );
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).not.toHaveBeenCalled();
      },
    );
  });

  it('adds the activation reserve for TRC-10 when toAddress is missing', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const tokenAsset = createTrc10Asset('50');
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '3',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: tokenAsset.id,
            value: '50',
          },
        };

        const mockAssets: [Asset, Asset] = [tokenAsset, createNativeAsset('1')];
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '0.5',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(
          createMockTransferTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        // 0.5 transfer fee alone fits in 1 TRX, but the 1.1 activation
        // reserve does not.
        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        });
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: mockAccount.address,
        });
      },
    );
  });

  it('returns insufficient balance to cover fee for TRC-20 when toAddress is missing and TRX cannot cover the transfer fee', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const assetId =
          'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '4',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId,
            value: '50',
          },
        };

        const mockAssets: [Asset, Asset] = [
          createTokenAsset('50'),
          createNativeAsset('0.5'),
        ];
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(
          createMockTransferTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        });
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).not.toHaveBeenCalled();
      },
    );
  });

  it('uses provided toAddress when building the transaction for fee estimation', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '2',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        const mockAsset = createNativeAsset('100');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const builtTransaction = createMockTransferTransaction();
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(builtTransaction);
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ valid: true, errors: [] });
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: mockAsset,
          amount: new BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
          scope,
          transaction: builtTransaction,
          feeLimit: FEE_LIMIT,
          skipAccountActivation: false,
        });
      },
    );
  });

  it('passes amount as BigNumber (not number) to preserve decimal precision', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '5',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '0.99',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        const mockAsset = createNativeAsset('100');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const builtTransaction = createMockTransferTransaction();
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '0',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(builtTransaction);
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        await handler.handle(request);

        const [buildTransactionParams] = mockSendService.buildTransaction.mock
          .calls[0] as [Parameters<SendService['buildTransaction']>[0]];
        const calledAmount = buildTransactionParams.amount;

        // Must be a BigNumber, not a number — prevents IEEE 754 precision loss
        expect(calledAmount).toBeInstanceOf(BigNumber);
        // Must preserve exact decimal representation (0.99, not 0.98999999999999999...)
        expect(calledAmount.toString()).toBe('0.99');
      },
    );
  });

  it('returns insufficient balance when the asset balance is too low and toAddress is missing', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '3',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
          },
        };

        const lowBalanceAsset = createNativeAsset('5');
        const mockAssets: [Asset, Asset] = [lowBalanceAsset, lowBalanceAsset];

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(mockFeeCalculatorService.computeFee).not.toHaveBeenCalled();
      },
    );
  });

  it('returns insufficient balance to cover fee when toAddress is provided and fees exceed the native balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request: OnAmountInputRequest = {
          jsonrpc: '2.0' as const,
          id: '4',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        const mockAsset = createNativeAsset('10');
        const mockAssets: [Asset, Asset] = [mockAsset, mockAsset];
        const builtTransaction = createMockTransferTransaction();
        const mockFees: ComputeFeeResult = {
          fees: [
            {
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: nativeTokenId,
                amount: '1',
                fungible: true,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        };

        mockAccountsService.findById.mockResolvedValue(mockAccount);
        mockAssetsService.getAccountAssetsByIDs.mockResolvedValue(mockAssets);
        mockSendService.buildTransaction.mockResolvedValue(builtTransaction);
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        });
      },
    );
  });

  it('tracks the error', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockSnapClient }) => {
        const error = new Error('Test error');

        mockAccountsService.findById.mockRejectedValue(error);

        await handler.handle({
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.OnAmountInput,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: nativeTokenId,
            value: '10',
          },
        });

        expect(mockSnapClient.trackError).toHaveBeenCalledWith(error);
      },
    );
  });
});

describe('ClientRequestHandler - computeStakeFee', () => {
  it('computes fee breakdown for TRX staking on mainnet', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockFeeCalculatorService,
        mockTronWebFactory,
        mockTronWeb,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ComputeStakeFee,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            value: '10',
            options: {
              purpose: 'ENERGY' as const,
            },
          },
        };

        const scope = Network.Mainnet;

        // Mock account lookup
        mockAccountsService.findByIdOrThrow.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          entropySource: 'test-entropy',
          derivationPath: [],
        });

        const builtTransaction = {
          txID: 'stake-tx-id',

          raw_data: {
            contract: [],
          },

          raw_data_hex: 'stake-hex',
        } as unknown as TronwebTypes.Transaction<TronwebTypes.FreezeBalanceV2Contract>;

        mockTronWeb.transactionBuilder.freezeBalanceV2.mockResolvedValue(
          builtTransaction,
        );

        // Native TRX asset for mainnet
        const nativeAssetId = Networks[scope].nativeToken.id;

        // Mock native balance
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createMockAsset({
            id: nativeAssetId,
            amount: '100',
            chainId: scope,
          }),
        );

        const fees = [
          {
            type: FeeType.Base,
            asset: {
              unit: Networks[scope].nativeToken.symbol,
              type: Networks[scope].nativeToken.id,
              amount: '0',
              fungible: true as const,
            },
          },
        ];
        mockFeeCalculatorService.computeFee.mockResolvedValue({
          fees,
          resources: { energy: '65000', bandwidth: '0' },
        });

        const result = await handler.handle(request);

        expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
        );
        // deriveTronKeypair is NOT called - no private key needed for fee computation
        expect(mockAccountsService.deriveTronKeypair).not.toHaveBeenCalled();
        expect(mockTronWebFactory.createClient).toHaveBeenCalledWith(scope);
        expect(
          mockTronWeb.transactionBuilder.freezeBalanceV2,
        ).toHaveBeenCalledWith(
          Number(trxToSun(10)),
          'ENERGY',
          'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
        );
        expect(mockAssetsService.getAccountAssetByID).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
          nativeAssetId,
        );
        // computeFee receives unsigned transaction (no signature field)
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
          scope,
          transaction: builtTransaction,
        });
        expect(result).toStrictEqual(fees);
      },
    );
  });

  it('returns insufficient balance error when staking more than balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '2',
          method: ClientRequestMethod.ComputeStakeFee,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            value: '10',
            options: {
              purpose: 'BANDWIDTH' as const,
            },
          },
        };

        mockAccountsService.findByIdOrThrow.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          entropySource: 'test-entropy',
          derivationPath: [],
        });

        // Account has only 5 TRX
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createMockAsset({
            id: Networks[Network.Mainnet].nativeToken.id,
            amount: '5',
            chainId: Network.Mainnet,
          }),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockFeeCalculatorService.computeFee).not.toHaveBeenCalled();
      },
    );
  });
});

describe('ClientRequestHandler - onStakeAmountInput', () => {
  const nativeAssetId = Networks[Network.Mainnet].nativeToken.id;

  const buildRequest = (value: string): JsonRpcRequest => ({
    jsonrpc: '2.0' as const,
    id: '1',
    method: ClientRequestMethod.OnStakeAmountInput,
    params: {
      accountId: TEST_ACCOUNT_ID,
      assetId: nativeAssetId,
      value,
    },
  });

  it('accepts a stake within the available balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue({
          balance: { amount: '10' },
        });

        const result = await handler.handle(buildRequest('5'));

        expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
        );
        expect(mockAssetsService.getAccountAssetByID).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
          nativeAssetId,
        );
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('rejects a stake greater than the available balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue({
          balance: { amount: '10' },
        });

        const result = await handler.handle(buildRequest('11'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
      },
    );
  });

  it('treats a missing asset as a zero balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(null);

        const result = await handler.handle(buildRequest('1'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
      },
    );
  });
});

describe('ClientRequestHandler - confirmStake', () => {
  const nativeAssetId = Networks[Network.Mainnet].nativeToken.id;

  const buildRequest = (value: string): JsonRpcRequest => ({
    jsonrpc: '2.0' as const,
    id: '1',
    method: ClientRequestMethod.ConfirmStake,
    params: {
      fromAccountId: TEST_ACCOUNT_ID,
      assetId: nativeAssetId,
      value,
      options: { purpose: 'ENERGY' as const },
    },
  });

  it('stakes the requested amount when the balance is sufficient', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        const account = createMockExtendedKeyringAccount();
        mockAccountsService.findByIdOrThrow.mockResolvedValue(account);
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue({
          balance: { amount: '10' },
        });

        const result = await handler.handle(buildRequest('5'));

        expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
        );
        expect(mockAssetsService.fetchAccountAssetByID).toHaveBeenCalledWith(
          account,
          nativeAssetId,
        );
        expect(mockStakingService.stake).toHaveBeenCalledWith(
          expect.objectContaining({
            account,
            assetId: nativeAssetId,
            purpose: 'ENERGY',
          }),
        );
        const stakeCall = mockStakingService.stake.mock.calls[0]?.[0] as
          | { amount: { toString(): string } }
          | undefined;
        expect(stakeCall?.amount.toString()).toBe('5');
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('rejects a stake greater than the available balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue({
          balance: { amount: '1' },
        });

        const result = await handler.handle(buildRequest('5'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockStakingService.stake).not.toHaveBeenCalled();
      },
    );
  });

  it('treats a missing asset as a zero balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(null);

        const result = await handler.handle(buildRequest('1'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockStakingService.stake).not.toHaveBeenCalled();
      },
    );
  });
});

describe('ClientRequestHandler - onUnstakeAmountInput', () => {
  const nativeAssetId = Networks[Network.Mainnet].nativeToken.id;

  const createStakedAsset = (
    energy: string,
    bandwidth: string,
  ): {
    balance: {
      amount: string;
      metadata: { staking: Record<string, string> };
    };
  } => ({
    balance: {
      amount: '0',
      metadata: {
        staking: {
          energy,
          bandwidth,
          rewards: '0',
          inLockPeriod: '0',
          readyForWithdrawal: '0',
        },
      },
    },
  });

  const buildRequest = (
    value: string,
    purpose: 'ENERGY' | 'BANDWIDTH' = 'ENERGY',
  ): JsonRpcRequest => ({
    jsonrpc: '2.0' as const,
    id: '1',
    method: ClientRequestMethod.OnUnstakeAmountInput,
    params: {
      accountId: TEST_ACCOUNT_ID,
      assetId: nativeAssetId,
      value,
      options: { purpose },
    },
  });

  it('accepts an energy unstake within the staked balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createStakedAsset('2000000', '3000000'),
        );

        const result = await handler.handle(buildRequest('1', 'ENERGY'));

        expect(mockAssetsService.getAccountAssetByID).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
          nativeAssetId,
        );
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('accepts a bandwidth unstake within the staked balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createStakedAsset('2000000', '3000000'),
        );

        const result = await handler.handle(buildRequest('2', 'BANDWIDTH'));

        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('rejects an unstake greater than the staked balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createStakedAsset('2000000', '3000000'),
        );

        const result = await handler.handle(buildRequest('5', 'ENERGY'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
      },
    );
  });

  it('treats a missing asset as a zero staked balance', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockAssetsService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(null);

        const result = await handler.handle(buildRequest('1', 'ENERGY'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
      },
    );
  });
});

describe('ClientRequestHandler - confirmUnstake', () => {
  const nativeAssetId = Networks[Network.Mainnet].nativeToken.id;

  const createStakedAsset = (
    energy: string,
    bandwidth: string,
  ): {
    balance: {
      amount: string;
      metadata: { staking: Record<string, string> };
    };
  } => ({
    balance: {
      amount: '0',
      metadata: {
        staking: {
          energy,
          bandwidth,
          rewards: '0',
          inLockPeriod: '0',
          readyForWithdrawal: '0',
        },
      },
    },
  });

  const buildRequest = (
    value: string,
    purpose: 'ENERGY' | 'BANDWIDTH' = 'ENERGY',
  ): JsonRpcRequest => ({
    jsonrpc: '2.0' as const,
    id: '1',
    method: ClientRequestMethod.ConfirmUnstake,
    params: {
      accountId: TEST_ACCOUNT_ID,
      assetId: nativeAssetId,
      value,
      options: { purpose },
    },
  });

  it('unstakes the requested amount when the staked balance is sufficient', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        const account = createMockExtendedKeyringAccount();
        mockAccountsService.findByIdOrThrow.mockResolvedValue(account);
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createStakedAsset('2000000', '3000000'),
        );

        const result = await handler.handle(buildRequest('1', 'ENERGY'));

        expect(mockStakingService.unstake).toHaveBeenCalledWith(
          expect.objectContaining({
            account,
            assetId: `${nativeAssetId}-staked-for-energy`,
          }),
        );
        const unstakeCall = mockStakingService.unstake.mock.calls[0]?.[0] as
          | { amount: { toString(): string } }
          | undefined;
        expect(unstakeCall?.amount.toString()).toBe('1');
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('rejects an unstake greater than the staked balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(
          createStakedAsset('2000000', '3000000'),
        );

        const result = await handler.handle(buildRequest('5', 'BANDWIDTH'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockStakingService.unstake).not.toHaveBeenCalled();
      },
    );
  });

  it('treats a missing asset as a zero staked balance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockStakingService,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(
          createMockExtendedKeyringAccount(),
        );
        mockAssetsService.getAccountAssetByID.mockResolvedValue(null);

        const result = await handler.handle(buildRequest('1', 'ENERGY'));

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });
        expect(mockStakingService.unstake).not.toHaveBeenCalled();
      },
    );
  });
});

describe('ClientRequestHandler - getMaxSendableAmount', () => {
  const TEST_TO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
  const TEST_ACCOUNT_ADDRESS = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
  const scope = Network.Mainnet;

  const createNativeAsset = (uiAmount: string): Asset =>
    createMockAsset({
      id: Networks[scope].nativeToken.id,
      amount: uiAmount,
      chainId: Network.Mainnet,
      symbol: 'TRX',
      name: 'Tron',
      decimals: 6,
      type: 'native',
    });

  const createUsdtAsset = (uiAmount: string): Asset =>
    createMockAsset({
      id: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      amount: uiAmount,
      chainId: Network.Mainnet,
      symbol: 'USDT',
      name: 'USDT',
      decimals: 6,
      type: 'trc20',
    });

  const createTrc10Asset = (uiAmount: string): Asset =>
    createMockAsset({
      id: 'tron:728126428/trc10:1002000',
      amount: uiAmount,
      chainId: Network.Mainnet,
      symbol: 'TRC10',
      name: 'TRC10',
      decimals: 6,
      type: 'trc10',
    });

  const createSendTransaction = ():
    | TronwebTypes.Transaction<TronwebTypes.TransferContract>
    | TronwebTypes.Transaction<TronwebTypes.TransferAssetContract>
    | TronwebTypes.Transaction<TronwebTypes.TriggerSmartContract> =>
    ({
      txID: 'send-tx-id',
      raw_data: { contract: [] },
      raw_data_hex: 'send-hex',
    }) as unknown as
      | TronwebTypes.Transaction<TronwebTypes.TransferContract>
      | TronwebTypes.Transaction<TronwebTypes.TransferAssetContract>
      | TronwebTypes.Transaction<TronwebTypes.TriggerSmartContract>;

  const createSendFees = (trxFee: string): ComputeFeeResult => ({
    fees: [
      {
        type: FeeType.Base,
        asset: {
          unit: 'TRX',
          type: Networks[scope].nativeToken.id,
          amount: trxFee,
          fungible: true as const,
        },
      },
    ],
    resources: { energy: '0', bandwidth: '266' },
  });

  const mockAccount = (mockAccountsService: {
    findByIdOrThrow: Mock;
  }): void => {
    mockAccountsService.findByIdOrThrow.mockResolvedValue({
      id: TEST_ACCOUNT_ID,
      address: TEST_ACCOUNT_ADDRESS,
      entropySource: 'test-entropy',
      derivationPath: [],
    });
  };

  const mockAssets = (
    mockAssetsService: { getAccountAssetsByIDs: Mock },
    asset: Asset | null,
    nativeToken: Asset | null,
  ): void => {
    mockAssetsService.getAccountAssetsByIDs.mockResolvedValue([
      asset,
      nativeToken,
    ]);
  };

  it('returns the maximum TRX sendable for a known destination', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
            toAddress: TEST_TO_ADDRESS,
          },
        };

        const sentAsset = createNativeAsset('100');
        mockAccount(mockAccountsService);
        mockAssets(mockAssetsService, sentAsset, createNativeAsset('100'));

        const builtTransaction = createSendTransaction();
        mockSendService.buildTransaction.mockResolvedValue(builtTransaction);

        const feeResult = createSendFees('0.3');
        mockFeeCalculatorService.computeFee.mockResolvedValue(feeResult);

        const result = await handler.handle(request);

        // The balances come from the same source as onAmountInput.
        expect(mockAssetsService.getAccountAssetsByIDs).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
          [Networks[scope].nativeToken.id, Networks[scope].nativeToken.id],
        );
        // The probe transaction is built with the full balance as the amount.
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: sentAsset,
          amount: BigNumber('100'),
          feeLimit: FEE_LIMIT,
        });
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).not.toHaveBeenCalled();
        expect(result).toStrictEqual({ amount: '99.7' });
      },
    );
  });

  it('re-quotes the fee when a shorter encoded amount fits the available bandwidth', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '2',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
            toAddress: TEST_TO_ADDRESS,
          },
        };

        // 0.016384 TRX encodes to 3 varint bytes; 0.016383 TRX to 2.
        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createNativeAsset('0.016384'),
          createNativeAsset('0.016384'),
        );

        mockSendService.buildTransaction.mockImplementation(
          async ({ amount }) => ({
            ...createSendTransaction(),
            amount,
          }),
        );
        mockFeeCalculatorService.computeFee
          .mockResolvedValueOnce(createSendFees('0.345'))
          .mockResolvedValueOnce(createSendFees('0'));

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0.016383' });
      },
    );
  });

  it('reserves account activation when the destination is omitted', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '2',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createNativeAsset('100'),
          createNativeAsset('100'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        // The probe transaction is built to the zero address.
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: NULL_ADDRESS,
          asset: expect.objectContaining({
            id: Networks[scope].nativeToken.id,
          }),
          amount: BigNumber('100'),
          feeLimit: FEE_LIMIT,
        });
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: TEST_ACCOUNT_ADDRESS,
        });
        // amount = 100 - (0.3 + 1.1)
        expect(result).toStrictEqual({ amount: '98.6' });
      },
    );
  });

  it('returns 0 when the TRX balance cannot cover the fees', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '3',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createNativeAsset('0.1'),
          createNativeAsset('0.1'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0' });
      },
    );
  });

  it('returns 0 when the TRX balance is zero', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '4',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createNativeAsset('0'),
          createNativeAsset('0'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0' });
        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(mockFeeCalculatorService.computeFee).not.toHaveBeenCalled();
      },
    );
  });

  it('returns the full USDT balance when the account can cover the transfer fee', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '5',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        const sentAsset = createUsdtAsset('50');
        mockAccount(mockAccountsService);
        mockAssets(mockAssetsService, sentAsset, createNativeAsset('10'));

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        const feeResult = createSendFees('0.3');
        mockFeeCalculatorService.computeFee.mockResolvedValue(feeResult);

        const result = await handler.handle(request);

        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: sentAsset,
          amount: BigNumber('50'),
          feeLimit: FEE_LIMIT,
        });
        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).not.toHaveBeenCalled();
        expect(result).toStrictEqual({ amount: '50' });
      },
    );
  });

  it('normalizes a small TRC-20 balance to plain decimal notation', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '6',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createUsdtAsset('1e-8'),
          createNativeAsset('10'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0.00000001' });
      },
    );
  });

  it('returns the full TRC-20 balance when the destination is omitted', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '7',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createUsdtAsset('50'),
          createNativeAsset('10'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );

        const result = await handler.handle(request);

        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).not.toHaveBeenCalled();
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith(
          expect.objectContaining({ skipAccountActivation: true }),
        );
        expect(result).toStrictEqual({ amount: '50' });
      },
    );
  });

  it('reserves account activation for TRC-10 when the destination is omitted', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '7',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc10:1002000',
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createTrc10Asset('50'),
          createNativeAsset('10'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.5'),
        );
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: TEST_ACCOUNT_ADDRESS,
        });
        expect(result).toStrictEqual({ amount: '50' });
      },
    );
  });

  it('returns 0 for TRC-10 when the omitted destination activation reserve cannot be covered', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '8',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc10:1002000',
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createTrc10Asset('50'),
          createNativeAsset('1'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.5'),
        );
        mockFeeCalculatorService.getAccountActivationFee.mockResolvedValue({
          trxFee: BigNumber('1.1'),
          bandwidthNeeded: ZERO,
        });

        const result = await handler.handle(request);

        expect(
          mockFeeCalculatorService.getAccountActivationFee,
        ).toHaveBeenCalledWith({
          scope,
          toAddress: undefined,
          senderAddress: TEST_ACCOUNT_ADDRESS,
        });
        expect(result).toStrictEqual({ amount: '0' });
      },
    );
  });

  it('returns 0 when TRX cannot cover the USDT transfer fee', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '6',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createUsdtAsset('50'),
          createNativeAsset('0.1'),
        );

        mockSendService.buildTransaction.mockResolvedValue(
          createSendTransaction(),
        );
        mockFeeCalculatorService.computeFee.mockResolvedValue(
          createSendFees('0.3'),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0' });
      },
    );
  });

  it('returns 0 when the USDT balance is zero', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '7',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(
          mockAssetsService,
          createUsdtAsset('0'),
          createNativeAsset('10'),
        );

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0' });
        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(mockFeeCalculatorService.computeFee).not.toHaveBeenCalled();
      },
    );
  });

  it('returns 0 when the account does not hold the asset', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '8',
          method: ClientRequestMethod.GetMaxSendableAmount,
          params: {
            accountId: TEST_ACCOUNT_ID,
            assetId: Networks[scope].nativeToken.id,
            toAddress: TEST_TO_ADDRESS,
          },
        };

        mockAccount(mockAccountsService);
        mockAssets(mockAssetsService, null, null);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({ amount: '0' });
        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(mockFeeCalculatorService.computeFee).not.toHaveBeenCalled();
      },
    );
  });

  it('throws on an invalid destination address', async () => {
    await withClientRequestHandler(async ({ handler }) => {
      const request = {
        jsonrpc: '2.0' as const,
        id: '9',
        method: ClientRequestMethod.GetMaxSendableAmount,
        params: {
          accountId: TEST_ACCOUNT_ID,
          assetId: Networks[scope].nativeToken.id,
          toAddress: 'not-a-tron-address',
        },
      };

      await expect(handler.handle(request)).rejects.toThrow(InvalidParamsError);
    });
  });
});

describe('ClientRequestHandler - confirmSend validation', () => {
  const TEST_TO_ADDRESS = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';
  const scope = Network.Mainnet;

  it('returns InsufficientBalance when validateSend returns InsufficientBalance', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockConfirmationHandler,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '10',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        // Mock account found
        mockAccountsService.findById.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
          entropySource: 'test-entropy',
          derivationPath: [],
          type: 'tron:basic',
        });

        // Mock asset found
        const mockAsset = createMockAsset({
          id: Networks[scope].nativeToken.id,
          amount: '100',
          chainId: scope,
          symbol: 'TRX',
          name: 'Tron',
          decimals: 6,
          type: 'native',
        });
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(mockAsset);

        // validateSend returns insufficient balance
        mockSendService.validateSend.mockResolvedValue({
          valid: false,
          errorCode: 'InsufficientBalance',
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });

        expect(mockSendService.validateSend).toHaveBeenCalledWith({
          scope,
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: mockAsset,
          amount: BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });

        // Should not proceed to build transaction or confirmation
        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(
          mockConfirmationHandler.confirmTransactionRequest,
        ).not.toHaveBeenCalled();
      },
    );
  });

  it('returns InsufficientBalanceToCoverFee when validateSend returns InsufficientBalanceToCoverFee', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockConfirmationHandler,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '99',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        mockAccountsService.findById.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
          entropySource: 'test-entropy',
          derivationPath: [],
          type: 'tron:basic',
        });

        const mockAsset = createMockAsset({
          id: Networks[scope].nativeToken.id,
          amount: '100',
          chainId: scope,
          symbol: 'TRX',
          name: 'Tron',
          decimals: 6,
          type: 'native',
        });
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(mockAsset);

        // validateSend returns insufficient balance to cover fee
        mockSendService.validateSend.mockResolvedValue({
          valid: false,
          errorCode: 'InsufficientBalanceToCoverFee',
        });

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        });

        expect(mockSendService.buildTransaction).not.toHaveBeenCalled();
        expect(
          mockConfirmationHandler.confirmTransactionRequest,
        ).not.toHaveBeenCalled();
      },
    );
  });

  it('does not sign or send the transaction when the user rejects the send', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
        mockConfirmationHandler,
        mockTransactionExpirationRefresherService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '10',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        mockAccountsService.findById.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
          entropySource: 'test-entropy',
          derivationPath: [],
          type: 'tron:basic',
        });
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(
          createMockAsset({
            id: Networks[scope].nativeToken.id,
            amount: '100',
            chainId: scope,
          }),
        );
        mockSendService.validateSend.mockResolvedValue({ valid: true });
        mockSendService.buildTransaction.mockResolvedValue({});
        mockFeeCalculatorService.computeFee.mockResolvedValue({
          fees: [],
          resources: { energy: '0', bandwidth: '0' },
        });
        mockTransactionExpirationRefresherService.ensureFreshRawData.mockResolvedValue(
          { expiration: 1_700_000_060_000 },
        );

        // User rejects.
        mockConfirmationHandler.confirmTransactionRequest.mockResolvedValue({
          confirmed: false,
          context: {},
        });

        await expect(handler.handle(request)).rejects.toThrow(
          UserRejectedRequestError,
        );
        expect(mockSendService.signAndSendTransaction).not.toHaveBeenCalled();
      },
    );
  });

  it('refreshes transaction raw data before send confirmation when validateSend returns valid', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
        mockFeeCalculatorService,
        mockConfirmationHandler,
        mockTransactionExpirationRefresherService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '10',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        const mockAccount = {
          id: TEST_ACCOUNT_ID,
          address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
          entropySource: 'test-entropy',
          derivationPath: [],
          type: 'tron:basic',
        };
        mockAccountsService.findById.mockResolvedValue(mockAccount);

        const mockAsset = createMockAsset({
          id: Networks[scope].nativeToken.id,
          amount: '100',
          chainId: scope,
          symbol: 'TRX',
          name: 'Tron',
          decimals: 6,
          type: 'native',
        });
        // validateSend returns valid.
        mockSendService.validateSend.mockResolvedValue({ valid: true });

        // Mock the rest of the flow.
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(mockAsset);

        const mockTransaction = {
          txID: 'test-tx-id',

          raw_data: {},

          raw_data_hex: 'test-hex',
        } as unknown as TronwebTypes.Transaction<TronwebTypes.TriggerSmartContract>;
        mockSendService.buildTransaction.mockResolvedValue(mockTransaction);
        const freshTransactionRawData = { expiration: 1_700_000_060_000 };
        mockTransactionExpirationRefresherService.ensureFreshRawData.mockResolvedValue(
          freshTransactionRawData,
        );

        const mockFees = {
          fees: [
            {
              type: 'base' as FeeType,
              asset: {
                unit: 'TRX',
                type: Networks[scope].nativeToken.id,
                amount: '0',
                fungible: true as const,
              },
            },
          ],
          resources: { energy: '0', bandwidth: '0' },
        } as ComputeFeeResult;
        mockFeeCalculatorService.computeFee.mockResolvedValue(mockFees);

        // User confirms, and the confirmation context is carried along.
        mockConfirmationHandler.confirmTransactionRequest.mockResolvedValue({
          confirmed: true,
          context: {
            securityProperties: { securityAlertResponse: 'Benign' },
          },
        });

        // Transaction sent successfully.
        mockSendService.signAndSendTransaction.mockResolvedValue({
          result: true,
          txid: 'broadcast-tx-id',
        });

        const result = await handler.handle(request);

        // Verify the full send flow.
        expect(mockSendService.validateSend).toHaveBeenCalledWith({
          scope,
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: mockAsset,
          amount: BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });
        expect(mockSendService.buildTransaction).toHaveBeenCalledWith({
          fromAccountId: TEST_ACCOUNT_ID,
          toAddress: TEST_TO_ADDRESS,
          asset: mockAsset,
          amount: BigNumber('10'),
          feeLimit: FEE_LIMIT,
        });
        expect(mockFeeCalculatorService.computeFee).toHaveBeenCalledWith({
          scope,
          transaction: mockTransaction,
          feeLimit: FEE_LIMIT,
        });
        expect(
          mockTransactionExpirationRefresherService.ensureFreshRawData,
        ).toHaveBeenCalledWith({
          scope,
          rawData: mockTransaction.raw_data,
        });
        expect(
          mockConfirmationHandler.confirmTransactionRequest,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            transactionRawData: freshTransactionRawData,
          }),
        );
        expect(mockSendService.signAndSendTransaction).toHaveBeenCalledWith(
          expect.objectContaining({
            context: {
              securityProperties: { securityAlertResponse: 'Benign' },
            },
          }),
        );

        // Verify the handler returns the submitted transaction.
        expect(result).toMatchObject({
          transactionId: 'broadcast-tx-id',
          status: 'submitted',
        });

        // buildTransaction must receive a BigNumber to preserve decimal precision
        const [buildTransactionParams] = mockSendService.buildTransaction.mock
          .calls[0] as [Parameters<SendService['buildTransaction']>[0]];
        const calledAmount = buildTransactionParams.amount;
        expect(calledAmount).toBeInstanceOf(BigNumber);
        expect(calledAmount.toString()).toBe('10');
      },
    );
  });

  it('returns Invalid error when account is not found', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockSendService }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '10',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        // Account not found
        mockAccountsService.findById.mockResolvedValue(null);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.Invalid }],
        });

        expect(mockSendService.validateSend).not.toHaveBeenCalled();
      },
    );
  });

  it('returns InsufficientBalance when asset is not found', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockAssetsService,
        mockSendService,
      }) => {
        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ConfirmSend,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            toAddress: TEST_TO_ADDRESS,
            amount: '10',
            assetId: Networks[scope].nativeToken.id,
          },
        };

        mockAccountsService.findById.mockResolvedValue({
          id: TEST_ACCOUNT_ID,
          address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
          entropySource: 'test-entropy',
          derivationPath: [],
          type: 'tron:basic',
        });

        // Asset not found
        mockAssetsService.fetchAccountAssetByID.mockResolvedValue(null);

        const result = await handler.handle(request);

        expect(result).toStrictEqual({
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        });

        expect(mockSendService.validateSend).not.toHaveBeenCalled();
      },
    );
  });
});

describe('ClientRequestHandler - claimUnstakedTrx', () => {
  const mockAccount = createMockExtendedKeyringAccount();

  it('claims unstaked TRX successfully when user confirms', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockStakingService,
        mockConfirmationHandler,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(mockAccount);
        mockStakingService.claimUnstakedTrx.mockResolvedValue(undefined);
        mockConfirmationHandler.confirmClaimUnstakedTrx.mockResolvedValue(true);

        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ClaimUnstakedTrx,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            assetId: Networks[Network.Mainnet].nativeToken.id,
          },
        };

        const result = await handler.handle(request);

        expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
        );
        expect(
          mockConfirmationHandler.confirmClaimUnstakedTrx,
        ).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
        });
        expect(mockStakingService.claimUnstakedTrx).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
        });
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('throws when user rejects the confirmation', async () => {
    await withClientRequestHandler(
      async ({
        handler,
        mockAccountsService,
        mockStakingService,
        mockConfirmationHandler,
      }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(mockAccount);
        mockConfirmationHandler.confirmClaimUnstakedTrx.mockResolvedValue(
          false,
        );

        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: ClientRequestMethod.ClaimUnstakedTrx,
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            assetId: Networks[Network.Mainnet].nativeToken.id,
          },
        };

        await expect(handler.handle(request)).rejects.toThrow(
          'User rejected the request.',
        );

        expect(
          mockConfirmationHandler.confirmClaimUnstakedTrx,
        ).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
        });
        expect(mockStakingService.claimUnstakedTrx).not.toHaveBeenCalled();
      },
    );
  });

  it('throws InvalidParamsError for invalid params', async () => {
    await withClientRequestHandler(async ({ handler }) => {
      const request = {
        jsonrpc: '2.0' as const,
        id: '1',
        method: ClientRequestMethod.ClaimUnstakedTrx,
        params: {
          fromAccountId: 'not-a-uuid',
          assetId: 'invalid-asset',
        },
      };

      await expect(handler.handle(request)).rejects.toThrow(
        'Invalid method parameter(s)',
      );
    });
  });
});

describe('ClientRequestHandler - claimTrxStakingRewards', () => {
  const mockAccount = createMockExtendedKeyringAccount();

  it('claims staking rewards successfully', async () => {
    await withClientRequestHandler(
      async ({ handler, mockAccountsService, mockStakingService }) => {
        mockAccountsService.findByIdOrThrow.mockResolvedValue(mockAccount);

        const request = {
          jsonrpc: '2.0' as const,
          id: '1',
          method: 'claimTrxStakingRewards',
          params: {
            fromAccountId: TEST_ACCOUNT_ID,
            assetId: Networks[Network.Mainnet].nativeToken.id,
          },
        };

        const result = await handler.handle(request);

        expect(mockAccountsService.findByIdOrThrow).toHaveBeenCalledWith(
          TEST_ACCOUNT_ID,
        );
        expect(mockStakingService.claimTrxStakingRewards).toHaveBeenCalledWith({
          account: mockAccount,
          scope: Network.Mainnet,
        });
        expect(result).toStrictEqual({ valid: true, errors: [] });
      },
    );
  });

  it('throws InvalidParamsError for invalid params', async () => {
    await withClientRequestHandler(async ({ handler }) => {
      const request = {
        jsonrpc: '2.0' as const,
        id: '1',
        method: 'claimTrxStakingRewards',
        params: {
          fromAccountId: 'not-a-uuid',
          assetId: 'invalid-asset',
        },
      };

      await expect(handler.handle(request)).rejects.toThrow(
        'Invalid method parameter(s)',
      );
    });
  });
});

describe('ClientRequestHandler - onAddressInput', () => {
  it('accepts a valid Tron address', async () => {
    await withClientRequestHandler(async ({ handler }) => {
      const result = await handler.handle({
        jsonrpc: '2.0' as const,
        id: '1',
        method: ClientRequestMethod.OnAddressInput,
        params: { value: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });
  });

  it('tracks the error', async () => {
    await withClientRequestHandler(async ({ handler, mockSnapClient }) => {
      await handler.handle({
        jsonrpc: '2.0',
        id: '1',
        method: ClientRequestMethod.OnAddressInput,
        params: {
          value: 'invalid-address',
        },
      });

      expect(mockSnapClient.trackError).toHaveBeenCalledWith(expect.any(Error));
    });
  });
});
