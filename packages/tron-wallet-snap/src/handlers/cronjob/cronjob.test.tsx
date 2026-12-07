import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  MaliciousAcknowledgementFormNames,
} from '@metamask/snap-networks-utils';
import type {
  AnalyticsService,
  IStateManager,
} from '@metamask/snap-networks-utils';
import type { JsonRpcRequest } from '@metamask/snaps-sdk';
import { UserInputEventType } from '@metamask/snaps-sdk';
import { strict as assert } from 'node:assert';
import type { Mocked, Mock } from 'vitest';

import type { PriceApiClient } from '../../clients/price-api/PriceApiClient';
import { SnapClient } from '../../clients/snap/SnapClient';
import type { TronHttpClient } from '../../clients/tron-http/TronHttpClient';
import type { TronWebFactory } from '../../clients/tronweb/TronWebFactory';
import {
  Network,
  TRACK_TX_INTERVAL,
  TRACK_TX_MAX_ATTEMPTS,
} from '../../constants';
import type { AccountsService } from '../../services/accounts/AccountsService';
import type { UnencryptedStateValue } from '../../services/state/stateTypes';
import { TransactionExpirationRefresherService } from '../../services/transaction-expiration-refresher/TransactionExpirationRefresherService';
import type { JsonTransactionRawData } from '../../services/transaction-expiration-refresher/types';
import type { TransactionScanService } from '../../services/transaction-scan/TransactionScanService';
import { SimulationStatus } from '../../services/transaction-scan/types';
import type { TransactionScanResult } from '../../services/transaction-scan/types';
import { FetchStatus } from '../../types/snap';
import { CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME } from '../../ui/confirmation/views/ConfirmSignTransaction/types';
import type { ConfirmSignTransactionContext } from '../../ui/confirmation/views/ConfirmSignTransaction/types';
import type { ConfirmTransactionRequestContext } from '../../ui/confirmation/views/ConfirmTransactionRequest/types';
import { createEventHandlers as createAcknowledgementHandlers } from '../../ui/confirmation/views/MaliciousAcknowledgement/events';
import { mockLogger } from '../../utils/mockLogger';
import { BackgroundEventMethod, CronHandler, CronjobMethod } from './cronjob';

const mockAnalyticsService = {
  trackTransactionFinalized: vi.fn().mockResolvedValue(undefined),
} as unknown as AnalyticsService;

/**
 * Subset of SnapClient methods exercised by `refreshConfirmationSend`.
 */
type MockSnapClient = Mocked<
  Pick<
    SnapClient,
    | 'getClientStatus'
    | 'createInterface'
    | 'showDialog'
    | 'updateInterface'
    | 'getInterfaceContext'
    | 'scheduleBackgroundEvent'
    | 'getPreferences'
    | 'trackError'
    | 'withInterfaceLock'
  >
>;

/**
 * Subset of State methods exercised by `refreshConfirmationSend`.
 */
type MockState = {
  getKey: Mock;
  setKey: Mock;
  setKeyWith: Mock;
};

/**
 * Subset of TransactionScanService methods exercised by
 * `refreshConfirmationSend`.
 */
type MockTransactionScanService = Mocked<
  Pick<TransactionScanService, 'scanTransaction'>
>;

type MockTronWebFactory = Mocked<Pick<TronWebFactory, 'createClient'>>;

type InterfaceContext =
  | ConfirmTransactionRequestContext
  | ConfirmSignTransactionContext;

const MOCK_BLOCK_TIMESTAMP = 1_700_000_000_000;

const getRefBlockBytes = (number: number): string =>
  number.toString(16).slice(-4).padStart(4, '0');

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

/**
 * Builds a mock scan result for use in tests.
 *
 * @param overrides - Optional overrides for the scan result.
 * @returns A mock TransactionScanResult.
 */
function buildMockScanResult(
  overrides: Partial<TransactionScanResult> = {},
): TransactionScanResult {
  return {
    status: 'SUCCESS',
    simulationStatus: SimulationStatus.Completed,
    estimatedChanges: {
      assets: [
        {
          type: 'out',
          value: '1000000',
          price: '0.1',
          symbol: 'TRX',
          name: 'Tron',
          logo: null,
          assetType: 'TRC20',
        },
      ],
    },
    validation: { type: 'Benign', reason: null },
    error: null,
    validationError: null,
    ...overrides,
  };
}

/**
 * Builds a mock interface context for the send confirmation dialog.
 *
 * @param overrides - Optional overrides for context fields.
 * @returns A mock ConfirmTransactionRequestContext.
 */
function buildMockInterfaceContext(
  overrides: Partial<ConfirmTransactionRequestContext> = {},
): ConfirmTransactionRequestContext {
  return {
    origin: DEFAULT_METAMASK_ORIGIN,
    scope: Network.Mainnet,
    fromAddress: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
    toAddress: 'TQkE4s6hQqxym4fYvtVLNEGPsaAChFqxPk',
    amount: '1',
    fees: [],
    asset: {
      id: `${Network.Mainnet}/slip44:195`,
      chainId: Network.Mainnet,
      balance: { amount: '10' },
      metadata: {
        type: 'native',
        symbol: 'TRX',
        name: 'Tron',
        decimals: 6,
      },
      price: {
        assetPriceType: 'fungible',
        price: 0,
        lastUpdated: 0,
        usdPrice: 0,
      },
      fiatValue: 0,
    },
    preferences: {
      locale: 'en',
      currency: 'usd',
      hideBalances: false,
      useSecurityAlerts: true,
      useExternalPricingData: true,
      simulateOnChainActions: true,
      useTokenDetection: true,
      batchCheckBalances: true,
      displayNftMedia: false,
      useNftDetection: false,
    },
    networkImage: '',
    tokenPrices: {},
    tokenPricesFetchStatus: FetchStatus.Fetched,
    scan: null,
    scanFetchStatus: FetchStatus.Initial,

    transactionRawData: {
      contract: [
        {
          type: 'TransferContract',
          parameter: {
            type_url: 'type.googleapis.com/protocol.TransferContract',
            value: {
              owner_address: '41a2155e688b2baebdfdacd073ba79f5b22946aacf',
              to_address: '4132f9c0c487f21716b7a8f12906b752889902655',
              amount: 1000000,
            },
          },
        },
      ],
      ref_block_bytes: '',
      ref_block_hash: '',
      expiration: 0,
      timestamp: 0,
    },
    accountType: 'tron:eoa',
    ...overrides,
    resources: overrides.resources ?? { energy: '0', bandwidth: '0' },
  };
}

/**
 * Builds a mock interface context for the signTransaction confirmation dialog.
 *
 * @param overrides - Optional overrides for context fields.
 * @returns A mock ConfirmSignTransactionContext.
 */
function buildMockSignTransactionInterfaceContext(
  overrides: Partial<ConfirmSignTransactionContext> = {},
): ConfirmSignTransactionContext {
  return {
    scope: Network.Mainnet,
    account: {
      id: 'account-1',
      address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      options: {},
      methods: ['signMessage', 'signTransaction'],
      type: 'tron:eoa',
      scopes: [Network.Mainnet],
      entropySource: 'entropy-source-1',
      derivationPath: "m/44'/195'/0'/0/0",
      index: 0,
    },
    transaction: {
      rawDataHex: '0a02beef',
      type: 'TransferContract',
    },
    origin: 'https://example.com',
    preferences: {
      locale: 'en',
      currency: 'usd',
      hideBalances: false,
      useSecurityAlerts: true,
      useExternalPricingData: true,
      simulateOnChainActions: true,
      useTokenDetection: true,
      batchCheckBalances: true,
      displayNftMedia: false,
      useNftDetection: false,
    },
    networkImage: '',
    scan: null,
    scanFetchStatus: FetchStatus.Initial,
    tokenPrices: {},
    tokenPricesFetchStatus: FetchStatus.Fetched,
    fees: [],
    feesFetchStatus: FetchStatus.Fetched,
    isInsufficientBalance: false,
    ...overrides,
    resources: overrides.resources ?? { energy: '0', bandwidth: '0' },
  };
}

/**
 * Builds a mock SnapClient with only the methods exercised by the
 * `refreshConfirmationSend` flow.
 *
 * @param interfaceContext - The value `getInterfaceContext` resolves to.
 * @returns A mock SnapClient.
 */
function buildMockSnapClient(
  interfaceContext: InterfaceContext | null,
): MockSnapClient {
  return {
    getClientStatus: vi.fn().mockResolvedValue({ active: true, locked: false }),
    createInterface: vi.fn().mockResolvedValue('interface-id'),
    showDialog: vi.fn().mockResolvedValue(true),
    updateInterface: vi.fn().mockResolvedValue(undefined),
    getInterfaceContext: vi.fn().mockResolvedValue(interfaceContext),
    scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
    getPreferences: vi.fn().mockResolvedValue({}),
    trackError: vi.fn().mockResolvedValue(undefined),
    withInterfaceLock: vi.fn(async (_id, callback) =>
      callback(),
    ) as MockSnapClient['withInterfaceLock'],
  };
}

/**
 * Builds a mock State with only the methods exercised by the
 * `refreshConfirmationSend` flow.
 *
 * @param mapInterfaceNameToId - The value `getKey` resolves to.
 * @returns A mock State.
 */
function buildMockState(
  mapInterfaceNameToId: Record<string, string>,
): MockState {
  return {
    setKey: vi.fn().mockResolvedValue(undefined),
    setKeyWith: vi.fn().mockResolvedValue(undefined),
    getKey: vi.fn().mockResolvedValue(mapInterfaceNameToId),
  };
}

/**
 * Builds a mock TransactionScanService with only the methods exercised by
 * the `refreshConfirmationSend` flow.
 *
 * @param scanResult - The value `scanTransaction` resolves to.
 * @returns A mock TransactionScanService.
 */
function buildMockTransactionScanService(
  scanResult: TransactionScanResult,
): MockTransactionScanService {
  return {
    scanTransaction: vi.fn().mockResolvedValue(scanResult),
  };
}

/**
 * Builds a mock TronWebFactory for transaction metadata refresh tests.
 *
 * @param options - The mock block options.
 * @param options.currentBlock - The block returned by getCurrentBlock.
 * @param options.referencedBlock - The block returned by getBlockByNumber.
 * @param options.currentBlockError - The error thrown by getCurrentBlock.
 * @returns A mock TronWebFactory.
 */
function buildMockTronWebFactory({
  currentBlock,
  currentBlockError,
  referencedBlock,
}: {
  currentBlock: ReturnType<typeof createBlock>;
  currentBlockError?: Error;
  referencedBlock?: ReturnType<typeof createBlock>;
}): MockTronWebFactory {
  return {
    createClient: vi.fn().mockReturnValue({
      trx: {
        getCurrentBlock: currentBlockError
          ? vi.fn().mockRejectedValue(currentBlockError)
          : vi.fn().mockResolvedValue(currentBlock),
        getBlockByNumber: vi
          .fn()
          .mockResolvedValue(referencedBlock ?? currentBlock),
      },
      utils: {
        deserializeTx: {
          deserializeTransaction: vi.fn().mockReturnValue({
            contract: [
              {
                type: 'TransferContract',
                parameter: {
                  type_url: 'type.googleapis.com/protocol.TransferContract',
                  value: {
                    owner_address: '41a2155e688b2baebdfdacd073ba79f5b22946aacf',
                    to_address: '4132f9c0c487f21716b7a8f12906b752889902655',
                    amount: 1000000,
                  },
                },
              },
            ],
            ref_block_bytes: '0001',
            ref_block_hash: 'outdatedhash',
            expiration: currentBlock.block_header.raw_data.timestamp - 1,
            timestamp: currentBlock.block_header.raw_data.timestamp - 60_000,
          }),
        },
        transaction: {
          txJsonToPb: vi
            .fn()
            .mockImplementation(
              (transaction: JsonTransactionRawData) => transaction,
            ),
          txPbToRawDataHex: vi.fn().mockReturnValue('refreshed-raw-data-hex'),
          txPbToTxID: vi.fn().mockReturnValue('0xrefreshed-tx-id'),
        },
      },
    }),
  };
}

/**
 * Assembles a CronHandler from the given partial mocks. Type assertions are
 * concentrated here so that every other part of the test file stays
 * assertion-free.
 *
 * @param deps - The mock dependencies.
 * @param deps.mockSnapClient - The mock SnapClient.
 * @param deps.mockState - The mock State.
 * @param deps.mockTransactionScanService - The mock TransactionScanService.
 * @param deps.transactionExpirationRefresherService - The transaction metadata refresher.
 * @param deps.mockPriceApiClient - The price API client.
 * @returns A CronHandler instance wired to the mocks.
 */
function buildCronHandler({
  mockSnapClient,
  mockState,
  mockTransactionScanService,
  transactionExpirationRefresherService,
  mockPriceApiClient,
}: {
  mockSnapClient: MockSnapClient;
  mockState: MockState;
  mockTransactionScanService: MockTransactionScanService;
  mockPriceApiClient: { getMultipleSpotPrices: Mock };
  transactionExpirationRefresherService: Pick<
    TransactionExpirationRefresherService,
    'ensureFreshRawData' | 'deserializeTransaction' | 'isTransactionExpired'
  >;
}): CronHandler {
  return new CronHandler({
    logger: mockLogger,
    accountsService: {} as AccountsService,
    snapClient: mockSnapClient as unknown as SnapClient,
    state: mockState as unknown as IStateManager<UnencryptedStateValue>,
    priceApiClient: mockPriceApiClient as unknown as PriceApiClient,
    tronHttpClient: {} as TronHttpClient,
    transactionScanService:
      mockTransactionScanService as unknown as TransactionScanService,
    transactionExpirationRefresherService:
      transactionExpirationRefresherService as unknown as TransactionExpirationRefresherService,
    analyticsService: mockAnalyticsService,
  });
}

/**
 * The callback that `withCronHandler` calls.
 */
type WithCronHandlerCallback = (payload: {
  cronHandler: CronHandler;
  mockSnapClient: MockSnapClient;
  mockState: MockState;
  mockTransactionScanService: MockTransactionScanService;
  mockTronWebFactory: MockTronWebFactory;
  mockPriceApiClient: { getMultipleSpotPrices: Mock };
}) => Promise<void> | void;

/**
 * Options for the `withCronHandler` factory function.
 */
type WithCronHandlerOptions = {
  interfaceContext?: InterfaceContext | null;
  scanResult?: TransactionScanResult;
  mapInterfaceNameToId?: Record<string, string>;
  currentBlock?: ReturnType<typeof createBlock>;
  currentBlockError?: Error;
  referencedBlock?: ReturnType<typeof createBlock>;
  refreshRawData?: boolean;
  transactionExpired?: boolean;
  transactionExpiredError?: Error;
};

/**
 * Constructs a CronHandler with sensible defaults and calls the given test
 * function with the handler and all mocks. Overrides can be provided to
 * configure the mocks for specific test scenarios.
 *
 * @param args - Either a function, or an options bag + a function.
 */
async function withCronHandler(
  ...args:
    | [WithCronHandlerCallback]
    | [WithCronHandlerOptions, WithCronHandlerCallback]
): Promise<void> {
  const [options, testFunction] = args.length === 2 ? args : [{}, args[0]];

  const {
    interfaceContext = buildMockInterfaceContext(),
    scanResult = buildMockScanResult(),
    mapInterfaceNameToId = { confirmTransaction: 'interface-id-456' },
    currentBlock = createBlock({
      number: 200_000,
      timestamp: MOCK_BLOCK_TIMESTAMP,
    }),
    currentBlockError,
    referencedBlock,
    refreshRawData = false,
    transactionExpired = false,
    transactionExpiredError,
  } = options;

  const mockSnapClient = buildMockSnapClient(interfaceContext);
  const mockState = buildMockState(mapInterfaceNameToId);
  const mockTransactionScanService =
    buildMockTransactionScanService(scanResult);
  const mockPriceApiClient = {
    getMultipleSpotPrices: vi.fn().mockResolvedValue({}),
  };
  const mockTronWebFactory = buildMockTronWebFactory({
    currentBlock,
    currentBlockError,
    referencedBlock,
  });
  const transactionExpirationRefresherService =
    new TransactionExpirationRefresherService({
      tronWebFactory: mockTronWebFactory as unknown as TronWebFactory,
    });
  const passThroughTransactionExpirationRefresherService: Pick<
    TransactionExpirationRefresherService,
    'ensureFreshRawData' | 'deserializeTransaction' | 'isTransactionExpired'
  > = {
    ensureFreshRawData: async ({ rawData }) => rawData,
    deserializeTransaction:
      transactionExpirationRefresherService.deserializeTransaction.bind(
        transactionExpirationRefresherService,
      ),
    isTransactionExpired: transactionExpiredError
      ? vi.fn(async () => {
          throw transactionExpiredError;
        })
      : vi.fn(async () => transactionExpired),
  };

  const cronHandler = buildCronHandler({
    mockSnapClient,
    mockState,
    mockTransactionScanService,
    mockPriceApiClient,
    transactionExpirationRefresherService: refreshRawData
      ? transactionExpirationRefresherService
      : passThroughTransactionExpirationRefresherService,
  });

  await testFunction({
    cronHandler,
    mockSnapClient,
    mockState,
    mockTransactionScanService,
    mockPriceApiClient,
    mockTronWebFactory,
  });
}

describe('CronHandler', () => {
  it.each([
    {
      name: 'send scan',
      run: (handler: CronHandler): Promise<void> =>
        handler.refreshConfirmationSend(),
    },
    {
      name: 'prices',
      run: (handler: CronHandler): Promise<void> =>
        handler.refreshConfirmationPrices(),
    },
  ])(
    'locks $name context updates but not external requests',
    async ({ run }) => {
      const context = buildMockInterfaceContext();
      await withCronHandler(
        { interfaceContext: context },
        async ({
          cronHandler,
          mockSnapClient,
          mockTransactionScanService,
          mockPriceApiClient,
        }) => {
          let locked = false;
          mockSnapClient.withInterfaceLock.mockImplementation(
            async (_id, callback) => {
              locked = true;
              try {
                return await callback();
              } finally {
                locked = false;
              }
            },
          );
          mockSnapClient.updateInterface.mockImplementation(async () => {
            expect(locked).toBe(true);
            return null;
          });
          mockTransactionScanService.scanTransaction.mockImplementation(
            async () => {
              expect(locked).toBe(false);
              return buildMockScanResult();
            },
          );
          mockPriceApiClient.getMultipleSpotPrices.mockImplementation(
            async () => {
              expect(locked).toBe(false);
              return {};
            },
          );
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValue({ ...context, acknowledged: true });
          await run(cronHandler);
          expect(mockSnapClient.withInterfaceLock).toHaveBeenCalledTimes(2);
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);
          expect(
            mockSnapClient.updateInterface.mock.calls[0]?.[2],
          ).toMatchObject({ acknowledged: true });
          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalled();
        },
      );
    },
  );

  describe('handle', () => {
    const account = { id: 'account-1' };

    /**
     * Builds a CronHandler wired to mocks used by the dispatch tests.
     *
     * @param options - Optional client status and interface map overrides.
     * @param options.clientStatus - The client status returned by the snap.
     * @param options.mapInterfaceNameToId - The active interface map.
     * @returns The handler and its mocks.
     */
    function createHandler({
      clientStatus = { active: true, locked: false },
      mapInterfaceNameToId = {},
    }: {
      clientStatus?: { active: boolean; locked: boolean };
      mapInterfaceNameToId?: Record<string, string>;
    } = {}): {
      handler: CronHandler;
      accountsService: {
        getAllSelected: Mock;
        synchronize: Mock;
        findByIds: Mock;
        findById: Mock;
        synchronizeTransactions: Mock;
      };
      snapClient: MockSnapClient;
      state: MockState;
      tronHttpClient: { getTransactionInfoById: Mock };
    } {
      const accountsService = {
        getAllSelected: vi.fn().mockResolvedValue([account]),
        synchronize: vi.fn().mockResolvedValue(undefined),
        findByIds: vi.fn().mockResolvedValue([account]),
        findById: vi.fn().mockResolvedValue(account),
        synchronizeTransactions: vi.fn().mockResolvedValue(undefined),
      };
      const snapClient = {
        ...buildMockSnapClient(null),
        getClientStatus: vi.fn().mockResolvedValue(clientStatus),
      };
      const state = buildMockState(mapInterfaceNameToId);
      const tronHttpClient = {
        getTransactionInfoById: vi.fn().mockResolvedValue(null),
      };

      const handler = new CronHandler({
        logger: mockLogger,
        accountsService: accountsService as unknown as AccountsService,
        snapClient: snapClient as unknown as SnapClient,
        state: state as unknown as IStateManager<UnencryptedStateValue>,
        priceApiClient: {
          getMultipleSpotPrices: vi.fn(),
        } as unknown as PriceApiClient,
        tronHttpClient: tronHttpClient as unknown as TronHttpClient,
        transactionScanService: {} as TransactionScanService,
        transactionExpirationRefresherService:
          {} as TransactionExpirationRefresherService,
        analyticsService: mockAnalyticsService,
      });

      return { handler, accountsService, snapClient, state, tronHttpClient };
    }

    const createRequest = (method: string, params?: unknown): JsonRpcRequest =>
      ({
        jsonrpc: '2.0',
        id: 1,
        method,
        ...(params === undefined ? {} : { params }),
      }) as JsonRpcRequest;

    it.each([
      { active: false, locked: false },
      { active: true, locked: true },
    ])('ignores work when client status is %o', async (clientStatus) => {
      const { handler, accountsService, snapClient } = createHandler({
        clientStatus,
      });

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeSelectedAccounts),
      );

      expect(snapClient.getClientStatus).toHaveBeenCalled();
      expect(accountsService.getAllSelected).not.toHaveBeenCalled();
    });

    it.each([
      CronjobMethod.ContinuouslySynchronizeSelectedAccounts,
      BackgroundEventMethod.SynchronizeSelectedAccounts,
    ])('synchronizes selected accounts for %s', async (method) => {
      const { handler, accountsService } = createHandler();

      await handler.handle(createRequest(method));

      expect(accountsService.getAllSelected).toHaveBeenCalled();
      expect(accountsService.synchronize).toHaveBeenCalledWith([account]);
    });

    it('synchronizes the requested accounts', async () => {
      const { handler, accountsService } = createHandler();

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccounts, {
          accountIds: ['account-1', 'account-2'],
        }),
      );

      expect(accountsService.findByIds).toHaveBeenCalledWith([
        'account-1',
        'account-2',
      ]);
      expect(accountsService.synchronize).toHaveBeenCalledWith([account]);
    });

    it('does nothing when the requested accounts do not exist', async () => {
      const { handler, accountsService } = createHandler();
      accountsService.findByIds.mockResolvedValue([]);

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccounts, {
          accountIds: ['missing'],
        }),
      );

      expect(accountsService.synchronize).not.toHaveBeenCalled();
    });

    it('synchronizes a single account', async () => {
      const { handler, accountsService } = createHandler();

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccount, {
          accountId: 'account-1',
        }),
      );

      expect(accountsService.findById).toHaveBeenCalledWith('account-1');
      expect(accountsService.synchronize).toHaveBeenCalledWith([account]);
    });

    it('does nothing when the single account does not exist', async () => {
      const { handler, accountsService } = createHandler();
      accountsService.findById.mockResolvedValue(null);

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccount, {
          accountId: 'missing',
        }),
      );

      expect(accountsService.synchronize).not.toHaveBeenCalled();
    });

    it('synchronizes a single account transactions list', async () => {
      const { handler, accountsService } = createHandler();

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccountTransactions, {
          accountId: 'account-1',
        }),
      );

      expect(accountsService.synchronizeTransactions).toHaveBeenCalledWith([
        account,
      ]);
    });

    it('does nothing when the account transactions account does not exist', async () => {
      const { handler, accountsService } = createHandler();
      accountsService.findById.mockResolvedValue(null);

      await handler.handle(
        createRequest(BackgroundEventMethod.SynchronizeAccountTransactions, {
          accountId: 'missing',
        }),
      );

      expect(accountsService.synchronizeTransactions).not.toHaveBeenCalled();
    });

    it.each([
      BackgroundEventMethod.RefreshConfirmationPrices,
      BackgroundEventMethod.RefreshConfirmationSend,
      BackgroundEventMethod.RefreshSignTransaction,
    ])('dispatches %s to the interface map lookup', async (method) => {
      const { handler, state } = createHandler();

      await handler.handle(createRequest(method));

      expect(state.getKey).toHaveBeenCalledWith('mapInterfaceNameToId');
    });

    it('dispatches transaction tracking', async () => {
      const { handler, tronHttpClient } = createHandler();

      await handler.handle(
        createRequest(BackgroundEventMethod.TrackTransaction, {
          txId: 'tx-id',
          scope: Network.Mainnet,
          accountIds: ['account-1'],
          attempt: 0,
        }),
      );

      expect(tronHttpClient.getTransactionInfoById).toHaveBeenCalledWith(
        Network.Mainnet,
        'tx-id',
      );
    });

    it('throws for an unknown method', async () => {
      const { handler } = createHandler();

      await expect(
        handler.handle(createRequest('unknownMethod')),
      ).rejects.toThrow('Unknown cronjob method: unknownMethod');
    });
  });

  describe('refreshConfirmationPrices', () => {
    it('returns when no transaction request interface is active', async () => {
      await withCronHandler(
        { mapInterfaceNameToId: {} },
        async ({ cronHandler, mockSnapClient, mockPriceApiClient }) => {
          await cronHandler.refreshConfirmationPrices();

          expect(mockSnapClient.getInterfaceContext).not.toHaveBeenCalled();
          expect(
            mockPriceApiClient.getMultipleSpotPrices,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('returns when the interface context no longer exists', async () => {
      await withCronHandler(
        { interfaceContext: null },
        async ({ cronHandler, mockSnapClient, mockPriceApiClient }) => {
          await cronHandler.refreshConfirmationPrices();

          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
          expect(
            mockPriceApiClient.getMultipleSpotPrices,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('stops when the interface closes before prices are fetched', async () => {
      const context = buildMockInterfaceContext();
      await withCronHandler(
        { interfaceContext: context },
        async ({ cronHandler, mockSnapClient, mockPriceApiClient }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);

          await cronHandler.refreshConfirmationPrices();

          expect(
            mockPriceApiClient.getMultipleSpotPrices,
          ).not.toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('stops when the interface closes after prices are fetched', async () => {
      const context = buildMockInterfaceContext();
      await withCronHandler(
        { interfaceContext: context },
        async ({ cronHandler, mockSnapClient, mockPriceApiClient }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);

          await cronHandler.refreshConfirmationPrices();

          expect(mockPriceApiClient.getMultipleSpotPrices).toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(1);
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
        },
      );
    });

    it('fetches prices for the asset and the fee assets', async () => {
      const context = buildMockInterfaceContext({
        fees: [
          {
            asset: {
              type: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            },
          },
        ] as never,
      });
      await withCronHandler(
        { interfaceContext: context },
        async ({ cronHandler, mockPriceApiClient }) => {
          await cronHandler.refreshConfirmationPrices();

          expect(mockPriceApiClient.getMultipleSpotPrices).toHaveBeenCalledWith(
            [
              context.asset.assetType,
              'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            ],
            context.preferences.currency,
          );
        },
      );
    });

    it('logs when refreshing prices fails', async () => {
      const error = new Error('lock failed');
      await withCronHandler(async ({ cronHandler, mockSnapClient }) => {
        mockSnapClient.withInterfaceLock.mockRejectedValue(error);

        await cronHandler.refreshConfirmationPrices();

        expect(mockLogger.error).toHaveBeenCalledWith(
          '[⏰ CronHandler]',
          { error },
          'Could not refresh confirmation prices',
        );
      });
    });
  });

  describe('refreshConfirmationSend', () => {
    it('refreshes transaction validity without scanning when both scan preferences are disabled', async () => {
      const context = buildMockInterfaceContext();
      const interfaceContext = {
        ...context,
        preferences: {
          ...context.preferences,
          useSecurityAlerts: false,
          simulateOnChainActions: false,
        },
        scanFetchStatus: FetchStatus.Fetched,
      };

      await withCronHandler(
        { interfaceContext, refreshRawData: true },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);
          expect(
            mockSnapClient.updateInterface.mock.calls[0]?.[2],
          ).toMatchObject({
            scanFetchStatus: FetchStatus.Fetched,
          });
          expect(
            mockSnapClient.updateInterface.mock.calls[1]?.[2],
          ).toMatchObject({
            scanFetchStatus: FetchStatus.Fetched,
            transactionRawData: {
              ref_block_bytes: getRefBlockBytes(200_000),
              expiration: MOCK_BLOCK_TIMESTAMP + 60_000,
              timestamp: MOCK_BLOCK_TIMESTAMP,
            },
          });
          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.RefreshConfirmationSend,
            duration: 'PT20S',
          });
        },
      );
    });

    it('refreshes security scan and updates interface', async () => {
      await withCronHandler(
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              accountAddress: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
              options: ['simulation', 'validation'],
            }),
          );

          // Verify interface was updated (fetching state + final state)
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);

          // Verify next refresh was scheduled
          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.RefreshConfirmationSend,
            duration: 'PT20S',
          });
        },
      );
    });

    it('refreshes transaction metadata before refreshing security scan', async () => {
      const blockTimestamp = MOCK_BLOCK_TIMESTAMP;
      const currentBlock = createBlock({
        number: 200_000,
        timestamp: blockTimestamp,
        hashSegment: '0011223344556677',
      });
      const transactionRawData = structuredClone(
        buildMockInterfaceContext().transactionRawData,
      ) as JsonTransactionRawData;
      transactionRawData.ref_block_bytes = '0001';
      transactionRawData.ref_block_hash = 'outdatedhash';
      transactionRawData.expiration = blockTimestamp - 1;
      transactionRawData.timestamp = blockTimestamp - 60_000;
      const interfaceContext = buildMockInterfaceContext({
        transactionRawData,
      });

      await withCronHandler(
        { currentBlock, interfaceContext, refreshRawData: true },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          const scanPayload =
            mockTransactionScanService.scanTransaction.mock.calls[0]?.[0];
          const scannedRawData = scanPayload?.transactionRawData;
          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmTransactionRequestContext;

          expect(scannedRawData).not.toBe(interfaceContext.transactionRawData);
          expect(scannedRawData).toStrictEqual(
            expect.objectContaining({
              ref_block_bytes: getRefBlockBytes(200_000),
              ref_block_hash: '0011223344556677',
              expiration: blockTimestamp + 60_000,
              timestamp: blockTimestamp,
            }),
          );
          expect(finalContext.transactionRawData).toBe(scannedRawData);
        },
      );
    });

    it('exits early when no active interface exists', async () => {
      await withCronHandler(
        { mapInterfaceNameToId: {} },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('exits early when interface context no longer exists', async () => {
      await withCronHandler(
        { interfaceContext: null },
        async ({ cronHandler, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('skips refresh when required context fields are missing', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockInterfaceContext({ fromAddress: null }),
        },
        async ({ cronHandler, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('skips refresh when the transaction raw data is missing', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockInterfaceContext({
            transactionRawData: null,
          }),
        },
        async ({ cronHandler, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('stops when the interface closes after the scan', async () => {
      const context = buildMockInterfaceContext();
      await withCronHandler(
        { interfaceContext: context },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);
          mockSnapClient.withInterfaceLock.mockImplementation(
            async (_id, callback) => callback(),
          );
          mockTransactionScanService.scanTransaction.mockResolvedValue(
            buildMockScanResult(),
          );

          await cronHandler.refreshConfirmationSend();

          expect(mockTransactionScanService.scanTransaction).toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(1);
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
        },
      );
    });

    it('logs when refreshing the send confirmation fails', async () => {
      const error = new Error('lock failed');
      await withCronHandler(async ({ cronHandler, mockSnapClient }) => {
        mockSnapClient.withInterfaceLock.mockRejectedValue(error);

        await cronHandler.refreshConfirmationSend();

        expect(mockLogger.error).toHaveBeenCalledWith(
          '[⏰ CronHandler]',
          { error },
          'Could not refresh send confirmation',
        );
      });
    });

    it('handles scan failure gracefully and sets error state', async () => {
      await withCronHandler(
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          mockTransactionScanService.scanTransaction.mockRejectedValue(
            new Error('Scan API error'),
          );

          await cronHandler.refreshConfirmationSend();

          // Should still update interface with error status
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);

          // The final update should have scanFetchStatus: FetchStatus.Error
          const lastUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const contextArg = lastUpdateCall?.[2] as
            | InterfaceContext
            | undefined;
          expect(contextArg?.scanFetchStatus).toBe(FetchStatus.Error);
        },
      );
    });

    it('exits gracefully when interface closes during refresh', async () => {
      const context = buildMockInterfaceContext();
      await withCronHandler(
        { interfaceContext: context },
        async ({ cronHandler, mockSnapClient }) => {
          // First call returns context (initial check), second returns null (closed during scan)
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);

          await cronHandler.refreshConfirmationSend();

          // Should not schedule next refresh
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
        },
      );
    });

    it('includes only simulation when useSecurityAlerts is false', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockInterfaceContext({
            preferences: {
              locale: 'en',
              currency: 'usd',
              hideBalances: false,
              useSecurityAlerts: false,
              useExternalPricingData: true,
              simulateOnChainActions: true,
              useTokenDetection: true,
              batchCheckBalances: true,
              displayNftMedia: false,
              useNftDetection: false,
            },
          }),
        },
        async ({ cronHandler, mockTransactionScanService }) => {
          await cronHandler.refreshConfirmationSend();

          expect(
            mockTransactionScanService.scanTransaction,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              options: ['simulation'],
            }),
          );
        },
      );
    });
  });

  it.each([
    {
      flow: 'send',
      buildContext: buildMockInterfaceContext,
      interfaceName: 'confirmTransaction',
      refresh: (handler: CronHandler): Promise<void> =>
        handler.refreshConfirmationSend(),
    },
    {
      flow: 'sign',
      buildContext: buildMockSignTransactionInterfaceContext,
      interfaceName: CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME,
      refresh: (handler: CronHandler): Promise<void> =>
        handler.refreshSignTransaction(),
    },
  ])(
    'preserves malicious acknowledgement during a $flow background refresh',
    async ({ buildContext, interfaceName, refresh }) => {
      const context = buildContext();
      const interfaceContext = {
        ...context,
        acknowledgementScreen: true,
        acknowledged: true,
      };
      await withCronHandler(
        {
          interfaceContext,
          mapInterfaceNameToId: {
            [interfaceName]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          await refresh(cronHandler);
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);
          for (const call of mockSnapClient.updateInterface.mock.calls) {
            expect(call[2]).toMatchObject({
              acknowledgementScreen: true,
              acknowledged: true,
            });
            expect(JSON.stringify(call[1])).toContain('High-risk request');
            expect(JSON.stringify(call[1])).not.toContain('"disabled":true');
          }
        },
      );
    },
  );

  describe('refreshSignTransaction', () => {
    it('returns when no signTransaction interface is active', async () => {
      await withCronHandler(
        { mapInterfaceNameToId: {} },
        async ({ cronHandler, mockSnapClient }) => {
          await cronHandler.refreshSignTransaction();

          expect(mockSnapClient.getInterfaceContext).not.toHaveBeenCalled();
        },
      );
    });

    it('returns when the signTransaction context no longer exists', async () => {
      await withCronHandler(
        {
          interfaceContext: null,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          await cronHandler.refreshSignTransaction();

          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('returns when required signTransaction context fields are missing', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext({
            account: null,
          }),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          await cronHandler.refreshSignTransaction();

          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('stops when the interface closes before the scan', async () => {
      const context = buildMockSignTransactionInterfaceContext();
      await withCronHandler(
        {
          interfaceContext: context,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);

          await cronHandler.refreshSignTransaction();

          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();
          expect(mockSnapClient.updateInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('stops when the interface closes after the scan', async () => {
      const context = buildMockSignTransactionInterfaceContext();
      await withCronHandler(
        {
          interfaceContext: context,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(context)
            .mockResolvedValueOnce(null);

          await cronHandler.refreshSignTransaction();

          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(1);
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
        },
      );
    });

    it('logs when refreshing the signTransaction interface fails', async () => {
      const error = new Error('lock failed');
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext(),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          mockSnapClient.withInterfaceLock.mockRejectedValue(error);

          await cronHandler.refreshSignTransaction();

          expect(mockLogger.error).toHaveBeenCalledWith(
            '[⏰ CronHandler]',
            { error },
            'Could not refresh signTransaction',
          );
        },
      );
    });

    it('preserves the checkbox and an expired scan when their updates overlap', async () => {
      const initial = {
        ...buildMockSignTransactionInterfaceContext(),
        acknowledgementScreen: true,
        acknowledged: false,
      };
      await withCronHandler(
        {
          interfaceContext: initial,
          transactionExpired: true,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          let context: ConfirmSignTransactionContext = initial;
          let releaseScan!: () => void;
          let scanStarted!: () => void;
          let releaseCheckbox!: () => void;
          let checkboxStarted!: () => void;
          let refreshWaiting!: () => void;
          const scanGate = new Promise<void>((resolve) => {
            releaseScan = resolve;
          });
          const scanReady = new Promise<void>((resolve) => {
            scanStarted = resolve;
          });
          const checkboxGate = new Promise<void>((resolve) => {
            releaseCheckbox = resolve;
          });
          const checkboxReady = new Promise<void>((resolve) => {
            checkboxStarted = resolve;
          });
          const refreshReady = new Promise<void>((resolve) => {
            refreshWaiting = resolve;
          });
          const snapClient = new SnapClient();
          mockSnapClient.withInterfaceLock
            .mockImplementationOnce(async (id, callback) =>
              snapClient.withInterfaceLock(id, callback),
            )
            .mockImplementationOnce(async (id, callback) =>
              snapClient.withInterfaceLock(id, callback),
            )
            .mockImplementationOnce(async (id, callback) => {
              refreshWaiting();
              return await snapClient.withInterfaceLock(id, callback);
            })
            .mockImplementation(async (id, callback) =>
              snapClient.withInterfaceLock(id, callback),
            );
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(initial)
            .mockResolvedValueOnce(initial)
            .mockImplementationOnce(async () => {
              const snapshot = context;
              checkboxStarted();
              await checkboxGate;
              return snapshot;
            })
            .mockImplementation(async () => context);
          mockSnapClient.updateInterface.mockImplementation(
            async (_id, _ui, next) => {
              context = next as ConfirmSignTransactionContext;
              return null;
            },
          );
          mockTransactionScanService.scanTransaction.mockImplementation(
            async () => {
              scanStarted();
              await scanGate;
              return buildMockScanResult();
            },
          );
          const resolveInterface = vi.fn();
          const client = {
            ...mockSnapClient,
            resolveInterface,
          } as unknown as SnapClient;
          const handlers = createAcknowledgementHandlers(client);
          const onCheckbox =
            handlers[MaliciousAcknowledgementFormNames.Acknowledge];
          const onProceed = handlers[MaliciousAcknowledgementFormNames.Proceed];
          assert(onCheckbox);
          assert(onProceed);
          const refresh = cronHandler.refreshSignTransaction();
          await scanReady;
          const checkbox = onCheckbox({
            id: 'interface-id-456',
            event: {
              type: UserInputEventType.InputChangeEvent,
              name: MaliciousAcknowledgementFormNames.Acknowledge,
              value: true,
            },
          });
          await checkboxReady;
          releaseScan();
          await refreshReady;
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(1);
          releaseCheckbox();
          await Promise.all([checkbox, refresh]);
          expect(context.acknowledged).toBe(true);
          expect(context.scan?.error?.type).toBe('TransactionTaposExpired');
          await onProceed({
            id: 'interface-id-456',
            event: {
              type: UserInputEventType.ButtonClickEvent,
              name: MaliciousAcknowledgementFormNames.Proceed,
            },
          });
          expect(resolveInterface).not.toHaveBeenCalled();
        },
      );
    });

    it('locks both context updates and performs the security scan outside the lock', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext(),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          let locked = false;
          mockSnapClient.withInterfaceLock.mockImplementation(
            async (_id, callback) => {
              locked = true;
              try {
                return await callback();
              } finally {
                locked = false;
              }
            },
          );
          mockSnapClient.updateInterface.mockImplementation(async () => {
            expect(locked).toBe(true);
            return null;
          });
          mockTransactionScanService.scanTransaction.mockImplementation(
            async () => {
              expect(locked).toBe(false);
              return buildMockScanResult();
            },
          );
          await cronHandler.refreshSignTransaction();
          expect(mockSnapClient.withInterfaceLock).toHaveBeenCalledTimes(2);
          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);
          expect(mockTransactionScanService.scanTransaction).toHaveBeenCalled();
        },
      );
    });

    it('uses the latest context for the initial fetching update', async () => {
      const context = buildMockSignTransactionInterfaceContext();
      await withCronHandler(
        {
          interfaceContext: context,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient }) => {
          mockSnapClient.getInterfaceContext
            .mockResolvedValueOnce(context)
            .mockResolvedValue({ ...context, acknowledged: true });
          await cronHandler.refreshSignTransaction();
          expect(
            mockSnapClient.updateInterface.mock.calls[0]?.[2],
          ).toMatchObject({ acknowledged: true });
        },
      );
    });

    it('rescans the original payload without modifying it', async () => {
      const blockTimestamp = MOCK_BLOCK_TIMESTAMP;
      const currentBlock = createBlock({
        number: 200_000,
        timestamp: blockTimestamp,
        hashSegment: '0011223344556677',
      });
      const interfaceContext = buildMockSignTransactionInterfaceContext();
      const originalRawDataHex = interfaceContext.transaction.rawDataHex;

      await withCronHandler(
        {
          currentBlock,
          interfaceContext,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshSignTransaction();

          const scanPayload =
            mockTransactionScanService.scanTransaction.mock.calls[0]?.[0];
          const scannedRawData = scanPayload?.transactionRawData;
          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmSignTransactionContext;

          // The scanned payload is the deserialized original — never refreshed,
          // so its stale TAPOS/expiration values are preserved as-is.
          expect(scannedRawData).toStrictEqual(
            expect.objectContaining({
              ref_block_bytes: '0001',
              ref_block_hash: 'outdatedhash',
              expiration: blockTimestamp - 1,
              timestamp: blockTimestamp - 60_000,
            }),
          );
          // The stored serialized payload is left untouched.
          expect(finalContext.transaction.rawDataHex).toBe(originalRawDataHex);
        },
      );
    });

    it('sets error state when the scan fails', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext(),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          mockTransactionScanService.scanTransaction.mockRejectedValue(
            new Error('Scan API error'),
          );

          await cronHandler.refreshSignTransaction();

          expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);

          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmSignTransactionContext;

          expect(finalContext.scan).toBeNull();
          expect(finalContext.scanFetchStatus).toBe(FetchStatus.Error);
          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.RefreshSignTransaction,
            duration: 'PT20S',
          });
        },
      );
    });

    it('surfaces an expired scan result when the TAPOS check detects expiry', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext(),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
          transactionExpired: true,
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          mockTransactionScanService.scanTransaction.mockResolvedValue({
            status: 'SUCCESS',
            simulationStatus: SimulationStatus.Completed,
            estimatedChanges: { assets: [] },
            validation: { type: 'Malicious', reason: null },
            error: null,
            validationError: null,
          });
          await cronHandler.refreshSignTransaction();

          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmSignTransactionContext;

          // Expiry replaces the simulation result while preserving the verdict.
          expect(mockTransactionScanService.scanTransaction).toHaveBeenCalled();
          expect(finalContext.scan?.simulationStatus).toBe(
            SimulationStatus.Failed,
          );
          expect(finalContext.scan?.error?.type).toBe(
            'TransactionTaposExpired',
          );
          expect(finalContext.scan?.validation.type).toBe('Malicious');
          expect(finalContext.scanFetchStatus).toBe(FetchStatus.Fetched);
        },
      );
    });

    it('runs the TAPOS expiry check even when security scan is disabled', async () => {
      const interfaceContext = buildMockSignTransactionInterfaceContext();
      interfaceContext.preferences = {
        ...interfaceContext.preferences,
        useSecurityAlerts: false,
        simulateOnChainActions: false,
      };

      await withCronHandler(
        {
          interfaceContext,
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
          transactionExpired: true,
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshSignTransaction();

          // The security scan is skipped...
          expect(
            mockTransactionScanService.scanTransaction,
          ).not.toHaveBeenCalled();

          // ...and the refresh does not enter the Fetching state when the
          // security scan is disabled (matching main-branch behaviour), so the
          // confirm button stays enabled while the TAPOS check is in flight.
          const fetchingUpdateCall =
            mockSnapClient.updateInterface.mock.calls[0];
          const fetchingContext =
            fetchingUpdateCall?.[2] as ConfirmSignTransactionContext;
          expect(fetchingContext.scanFetchStatus).not.toBe(
            FetchStatus.Fetching,
          );

          // The local TAPOS-expiry check still surfaces the expired result,
          // which disables the confirm button once resolved (Failed simulation).
          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmSignTransactionContext;

          expect(finalContext.scan?.error?.type).toBe(
            'TransactionTaposExpired',
          );
          expect(finalContext.scan?.validation).toStrictEqual({
            type: 'Error',
            reason: null,
          });
          expect(finalContext.scanFetchStatus).toBe(FetchStatus.Fetched);
        },
      );
    });

    it('tracks error and skips scan when deserialization fails', async () => {
      const interfaceContext = buildMockSignTransactionInterfaceContext();
      const mockSnapClient = buildMockSnapClient(interfaceContext);
      const mockState = buildMockState({
        [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
      });
      const mockTransactionScanService = buildMockTransactionScanService(
        buildMockScanResult(),
      );
      const cronHandler = buildCronHandler({
        mockSnapClient,
        mockState,
        mockTransactionScanService,
        mockPriceApiClient: { getMultipleSpotPrices: vi.fn() },
        transactionExpirationRefresherService: {
          ensureFreshRawData: async ({ rawData }) => rawData,
          deserializeTransaction: vi
            .fn()
            .mockRejectedValue(new Error('deserialize failed')),
          isTransactionExpired: vi.fn().mockResolvedValue(false),
        },
      });

      await cronHandler.refreshSignTransaction();

      expect(mockTransactionScanService.scanTransaction).not.toHaveBeenCalled();
      expect(mockSnapClient.trackError).toHaveBeenCalledTimes(1);
      expect(mockSnapClient.updateInterface).toHaveBeenCalledTimes(2);
      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
        method: BackgroundEventMethod.RefreshSignTransaction,
        duration: 'PT20S',
      });
    });

    it('preserves the scan result when the TAPOS check throws', async () => {
      await withCronHandler(
        {
          interfaceContext: buildMockSignTransactionInterfaceContext(),
          mapInterfaceNameToId: {
            [CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME]: 'interface-id-456',
          },
          transactionExpiredError: new Error('tapos check failed'),
        },
        async ({ cronHandler, mockSnapClient, mockTransactionScanService }) => {
          await cronHandler.refreshSignTransaction();

          // The security re-scan still ran...
          expect(mockTransactionScanService.scanTransaction).toHaveBeenCalled();

          // ...and the TAPOS check fails safe: it logs the error and keeps the
          // benign scan instead of wiping it or synthesizing a false expired
          // result.
          const finalUpdateCall = mockSnapClient.updateInterface.mock.calls[1];
          const finalContext =
            finalUpdateCall?.[2] as ConfirmSignTransactionContext;

          expect(finalContext.scan?.simulationStatus).toBe(
            SimulationStatus.Completed,
          );
          expect(finalContext.scan?.error).toBeNull();
          expect(finalContext.scanFetchStatus).toBe(FetchStatus.Fetched);
        },
      );
    });
  });

  describe('trackTransaction', () => {
    const TX_ID = 'abc123txid';
    const ACCOUNT_ID = 'account-1';
    const ACCOUNT_IDS = [ACCOUNT_ID];

    type MockAccountsService = {
      findByIds: Mock;
      synchronize: Mock;
    };

    type WithTrackTransactionCronHandlerCallback<ReturnValue> = (payload: {
      cronHandler: CronHandler;
      mockSnapClient: MockSnapClient;
      mockAccountsService: MockAccountsService;
      mockTronHttpClient: Mocked<
        Pick<TronHttpClient, 'getTransactionInfoById'>
      >;
    }) => Promise<ReturnValue> | ReturnValue;

    /**
     * Wraps transaction tracking tests with fresh handler dependencies.
     *
     * @param testFunction - The test body receiving the handler and its mocks.
     * @returns The return value of the callback.
     */
    async function withTrackTransactionCronHandler<ReturnValue>(
      testFunction: WithTrackTransactionCronHandlerCallback<ReturnValue>,
    ): Promise<ReturnValue> {
      const mockSnapClient = {
        ...buildMockSnapClient(null),
      };
      vi.mocked(mockAnalyticsService.trackTransactionFinalized).mockClear();
      const mockAccountsService: MockAccountsService = {
        findByIds: vi.fn(),
        synchronize: vi.fn(),
      };
      const mockTronHttpClient: Mocked<
        Pick<TronHttpClient, 'getTransactionInfoById'>
      > = {
        getTransactionInfoById: vi.fn(),
      };
      const cronHandler = new CronHandler({
        logger: mockLogger,
        accountsService: mockAccountsService as unknown as AccountsService,
        snapClient: mockSnapClient as unknown as SnapClient,
        state: {} as unknown as IStateManager<UnencryptedStateValue>,
        priceApiClient: {} as PriceApiClient,
        tronHttpClient: mockTronHttpClient as unknown as TronHttpClient,
        transactionScanService: {} as unknown as TransactionScanService,
        transactionExpirationRefresherService:
          {} as unknown as TransactionExpirationRefresherService,
        analyticsService: mockAnalyticsService,
      });

      return await testFunction({
        cronHandler,
        mockSnapClient,
        mockAccountsService,
        mockTronHttpClient,
      });
    }

    it('schedules next attempt when transaction is not yet confirmed', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockSnapClient, mockTronHttpClient }) => {
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue(null);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.TrackTransaction,
            params: {
              txId: TX_ID,
              scope: Network.Mainnet,
              accountIds: ACCOUNT_IDS,
              attempt: 1,
            },
            duration: TRACK_TX_INTERVAL,
          });
        },
      );
    });

    it('keeps the security verdict when rescheduling an unconfirmed transaction', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockSnapClient, mockTronHttpClient }) => {
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue(null);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            securityProperties: { securityAlertResponse: 'Benign' },
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
            method: BackgroundEventMethod.TrackTransaction,
            params: {
              txId: TX_ID,
              scope: Network.Mainnet,
              accountIds: ACCOUNT_IDS,
              attempt: 1,
              securityProperties: { securityAlertResponse: 'Benign' },
            },
            duration: TRACK_TX_INTERVAL,
          });
        },
      );
    });

    it('syncs accounts and emits finalized event when transaction confirms', async () => {
      await withTrackTransactionCronHandler(
        async ({
          cronHandler,
          mockSnapClient,
          mockAccountsService,
          mockTronHttpClient,
        }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'SUCCESS' },
          });
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            transactionType: TransactionType.Send,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              method: BackgroundEventMethod.SynchronizeSelectedAccounts,
            }),
          );
          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).toHaveBeenCalledWith({
            origin: DEFAULT_METAMASK_ORIGIN,
            accountType: mockAccount.type,
            chainIdCaip: Network.Mainnet,
            transactionStatus: TransactionStatus.Confirmed,
            transactionType: TransactionType.Send,
          });
        },
      );
    });

    it('logs when the sender account cannot be found', async () => {
      await withTrackTransactionCronHandler(
        async ({
          cronHandler,
          mockSnapClient,
          mockAccountsService,
          mockTronHttpClient,
        }) => {
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'SUCCESS' },
          });
          mockAccountsService.findByIds.mockResolvedValue([]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
          });

          expect(mockLogger.error).toHaveBeenCalledWith(
            '[⏰ CronHandler]',
            { txId: TX_ID },
            'Sender account not found',
          );
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('validates the tracking params before tracking the transaction', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockTronHttpClient }) => {
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue(null);

          await cronHandler.handleTrackTransaction({
            jsonrpc: '2.0',
            id: 1,
            method: BackgroundEventMethod.TrackTransaction,
            params: {
              txId: TX_ID,
              scope: Network.Mainnet,
              accountIds: ACCOUNT_IDS,
              attempt: 0,
              securityProperties: { securityAlertResponse: 'Benign' },
            },
          });

          expect(
            mockTronHttpClient.getTransactionInfoById,
          ).toHaveBeenCalledWith(Network.Mainnet, TX_ID);
        },
      );
    });

    it('rejects tracking params with security fields at the top level', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockTronHttpClient }) => {
          await expect(
            cronHandler.handleTrackTransaction({
              jsonrpc: '2.0',
              id: 1,
              method: BackgroundEventMethod.TrackTransaction,
              params: {
                txId: TX_ID,
                scope: Network.Mainnet,
                accountIds: ACCOUNT_IDS,
                attempt: 0,
                securityAlertResponse: 'Benign',
              },
            }),
          ).rejects.toThrow('securityAlertResponse');
          expect(
            mockTronHttpClient.getTransactionInfoById,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('reports the security verdict on the finalized event', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockAccountsService, mockTronHttpClient }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'SUCCESS' },
          });
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            transactionType: TransactionType.Send,
            securityProperties: { securityAlertResponse: 'Benign' },
          });

          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).toHaveBeenCalledWith({
            origin: DEFAULT_METAMASK_ORIGIN,
            accountType: mockAccount.type,
            chainIdCaip: Network.Mainnet,
            transactionStatus: TransactionStatus.Confirmed,
            transactionType: TransactionType.Send,
            securityAlertResponse: 'Benign',
          });
        },
      );
    });

    it('carries a swap classification through to the finalized event', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockAccountsService, mockTronHttpClient }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'SUCCESS' },
          });
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            transactionType: TransactionType.Swap,
          });

          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).toHaveBeenCalledWith({
            origin: DEFAULT_METAMASK_ORIGIN,
            accountType: mockAccount.type,
            chainIdCaip: Network.Mainnet,
            transactionStatus: TransactionStatus.Confirmed,
            transactionType: TransactionType.Swap,
          });
        },
      );
    });

    it('carries a bridgeSend classification through to the finalized event', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockAccountsService, mockTronHttpClient }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'SUCCESS' },
          });
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            transactionType: TransactionType.BridgeSend,
          });

          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).toHaveBeenCalledWith({
            origin: DEFAULT_METAMASK_ORIGIN,
            accountType: mockAccount.type,
            chainIdCaip: Network.Mainnet,
            transactionStatus: TransactionStatus.Confirmed,
            transactionType: TransactionType.BridgeSend,
          });
        },
      );
    });

    it('reports a failed status when the transaction reverted on-chain', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockAccountsService, mockTronHttpClient }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue({
            blockNumber: 100,
            receipt: { result: 'REVERT' },
          });
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
          });

          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              transactionStatus: TransactionStatus.Failed,
            }),
          );
        },
      );
    });

    it('schedules retry after a transient error below the limit', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockSnapClient, mockTronHttpClient }) => {
          mockTronHttpClient.getTransactionInfoById.mockRejectedValue(
            new Error('Network error'),
          );

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: TRACK_TX_MAX_ATTEMPTS - 2,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              method: BackgroundEventMethod.TrackTransaction,
              params: expect.objectContaining({
                attempt: TRACK_TX_MAX_ATTEMPTS - 1,
              }),
            }),
          );
        },
      );
    });

    it('keeps the security verdict when retrying after a transient error', async () => {
      await withTrackTransactionCronHandler(
        async ({ cronHandler, mockSnapClient, mockTronHttpClient }) => {
          mockTronHttpClient.getTransactionInfoById.mockRejectedValue(
            new Error('Network error'),
          );

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: 0,
            securityProperties: { securityAlertResponse: 'Benign' },
          });

          expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              method: BackgroundEventMethod.TrackTransaction,
              params: expect.objectContaining({
                attempt: 1,
                securityProperties: { securityAlertResponse: 'Benign' },
              }),
            }),
          );
        },
      );
    });

    it('syncs accounts when an unconfirmed transaction reaches the limit', async () => {
      await withTrackTransactionCronHandler(
        async ({
          cronHandler,
          mockSnapClient,
          mockAccountsService,
          mockTronHttpClient,
        }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue(null);
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: TRACK_TX_MAX_ATTEMPTS - 1,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
          expect(mockAccountsService.findByIds).toHaveBeenCalledWith(
            ACCOUNT_IDS,
          );
          expect(mockAccountsService.synchronize).toHaveBeenCalledWith([
            mockAccount,
          ]);
          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('syncs accounts when a tracking error reaches the limit', async () => {
      await withTrackTransactionCronHandler(
        async ({
          cronHandler,
          mockSnapClient,
          mockAccountsService,
          mockTronHttpClient,
        }) => {
          const mockAccount = { id: ACCOUNT_ID, type: 'tron:eoa' };
          mockTronHttpClient.getTransactionInfoById.mockRejectedValue(
            new Error('Network error'),
          );
          mockAccountsService.findByIds.mockResolvedValue([mockAccount]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: TRACK_TX_MAX_ATTEMPTS - 1,
          });

          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
          expect(mockAccountsService.findByIds).toHaveBeenCalledWith(
            ACCOUNT_IDS,
          );
          expect(mockAccountsService.synchronize).toHaveBeenCalledWith([
            mockAccount,
          ]);
          expect(
            mockAnalyticsService.trackTransactionFinalized,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('skips sync when timeout fallback finds no accounts', async () => {
      await withTrackTransactionCronHandler(
        async ({
          cronHandler,
          mockSnapClient,
          mockAccountsService,
          mockTronHttpClient,
        }) => {
          mockTronHttpClient.getTransactionInfoById.mockResolvedValue(null);
          mockAccountsService.findByIds.mockResolvedValue([]);

          await cronHandler.trackTransaction({
            txId: TX_ID,
            scope: Network.Mainnet,
            accountIds: ACCOUNT_IDS,
            attempt: TRACK_TX_MAX_ATTEMPTS - 1,
          });

          expect(mockAccountsService.synchronize).not.toHaveBeenCalled();
          expect(mockSnapClient.scheduleBackgroundEvent).not.toHaveBeenCalled();
        },
      );
    });
  });
});
