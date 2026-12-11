import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type {
  AnalyticsService,
  ExtendedKeyringAccount,
  SecurityAlertsApiClient,
  TrackErrorFn,
} from '@metamask/snap-networks-utils';
import {
  SecurityAlertResponse,
  SecurityAlertsScanStatus,
} from '@metamask/snap-networks-utils';
import { TronWeb, Types as TronwebTypes } from 'tronweb';

import type { SecurityAlertSimulationValidationResponse } from '../../clients/security-alerts-api/structs';
import { Network } from '../../constants';
import { mockLogger } from '../../utils/mockLogger';
import { TransactionScanService } from './TransactionScanService';
import type { TransactionScanResult } from './types';
import { SimulationStatus } from './types';

const mockAnalyticsService = {
  trackSecurityScanCompleted: vi.fn().mockResolvedValue(undefined),
  trackSecurityAlertDetected: vi.fn().mockResolvedValue(undefined),
} as unknown as AnalyticsService;

describe('TransactionScanService', () => {
  const mockAccount: ExtendedKeyringAccount = {
    id: '550e8400-e29b-41d4-a716-446655440000',
    address: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
    type: 'tron:eoa',
    options: {},
    methods: [],
    scopes: [Network.Mainnet],
    entropySource: 'test-entropy',
    derivationPath: "m/44'/195'/0'/0/0",
    index: 0,
  };

  const createMockSecurityAlertsApiClient = (
    mockApiResponse: SecurityAlertSimulationValidationResponse,
  ): SecurityAlertsApiClient =>
    ({
      scanTransaction: vi.fn().mockResolvedValue(mockApiResponse),
    }) as unknown as SecurityAlertsApiClient;

  const createMockTrackError = (): TrackErrorFn => vi.fn();

  const createWellFormedTransactionRawData =
    (): TronwebTypes.Transaction['raw_data'] => ({
      contract: [
        {
          type: TronwebTypes.ContractType.TransferContract,
          parameter: {
            type_url: 'type.googleapis.com/protocol.TransferContract',
            value: {
              owner_address: `41${'a'.repeat(40)}`,

              to_address: `41${'b'.repeat(40)}`,
              amount: 990000,
            },
          },
        },
      ],

      ref_block_bytes: '0000',

      ref_block_hash: '0'.repeat(16),
      expiration: Date.now() + 60000,
      timestamp: Date.now(),
    });

  describe('estimated changes decimal precision', () => {
    it('computes display value from raw_value and decimals', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'NATIVE',
                asset: {
                  type: 'NATIVE',
                  symbol: 'TRX',
                  name: 'Tronix',
                  decimals: 6,
                },
                in: [],
                out: [
                  {
                    usd_price: '0.31',
                    summary: '',
                    // Simulates the API returning an imprecise float-to-string value
                    value: '0.98999999999999991',
                    // The raw integer value in smallest unit (sun) is exact

                    raw_value: '990000',
                  },
                ],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result?.estimatedChanges.assets[0]?.value).toBe('0.99');
    });

    it('falls back to "0" value when decimals is missing', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'NATIVE',
                asset: {
                  type: 'NATIVE',
                  symbol: 'TRX',
                  name: 'Tronix',
                  // decimals is missing
                },
                in: [],
                out: [
                  {
                    usd_price: '0.31',
                    summary: '',
                    value: '0.99',

                    raw_value: '990000',
                  },
                ],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      // Falls back to "0" value when decimals is missing
      expect(result?.estimatedChanges.assets[0]?.value).toBe('0');
    });

    it('falls back to "0" value when raw_value is missing', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'NATIVE',
                asset: {
                  type: 'NATIVE',
                  symbol: 'TRX',
                  name: 'Tronix',
                  decimals: 6,
                },
                in: [],
                out: [
                  {
                    usd_price: '0.31',
                    summary: '',
                    value: '0.99',

                    raw_value: '',
                  },
                ],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result?.estimatedChanges.assets[0]?.value).toBe('0');
    });

    it('handles decimals of 0 correctly (no decimal shift)', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'TRC10',
                asset: {
                  type: 'TRC10',
                  symbol: 'BTT',
                  name: 'BitTorrent',
                  decimals: 0,
                },
                in: [],
                out: [
                  {
                    usd_price: '0.001',
                    summary: '',
                    value: '1000',

                    raw_value: '1000',
                  },
                ],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      // 10^0 = 1, so raw_value / 1 = raw_value unchanged
      expect(result?.estimatedChanges.assets[0]?.value).toBe('1000');
    });

    it('computes precise value for TRC20 tokens with 18 decimals', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'ERC20',
                asset: {
                  type: 'ERC20',
                  symbol: 'WTRX',
                  name: 'Wrapped TRX',
                  decimals: 18,
                },
                in: [
                  {
                    usd_price: '0.31',
                    summary: '',
                    value: '1.49999999999999999',

                    raw_value: '1500000000000000000',
                  },
                ],
                out: [],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      // 18-decimal token: 1500000000000000000 / 10^18 = 1.5 (exact)
      expect(result?.estimatedChanges.assets[0]?.value).toBe('1.5');
      expect(result?.estimatedChanges.assets[0]?.type).toBe('in');
    });

    it('maps ERC721 NFT asset changes with token_id', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'NATIVE',
                asset: {
                  type: 'NATIVE',
                  symbol: 'TRX',
                  name: 'TRX',
                  decimals: 6,
                },
                in: [],
                out: [
                  {
                    usd_price: '0.315',
                    summary: 'Sending 1 TRX',
                    value: '1.0',

                    raw_value: '0xf4240',
                  },
                ],
              },
              {
                asset_type: 'ERC721',
                asset: {
                  type: 'ERC721',
                  symbol: 'SUN-V3-POS',
                  name: 'Sunswap V3 Positions NFT-V1',

                  logo_url:
                    'https://cdn.blockaid.io/nft/0x72DB65b2e023E4783D46023e7135c692E527F6CB/tron/sec/example',
                },
                in: [
                  {
                    summary: 'Receiving Sunswap V3 Positions NFT-V1 #1495',

                    token_id: '0x5d7',

                    arbitrary_collection_token: false,

                    logo_url:
                      'https://cdn.blockaid.io/nft/0x72DB65b2e023E4783D46023e7135c692E527F6CB/1495/tron/sec/example',
                  },
                ],
                out: [],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tm2.sun.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result?.status).toBe('SUCCESS');
      expect(result?.estimatedChanges.assets).toHaveLength(2);

      // Native TRX out
      expect(result?.estimatedChanges.assets[0]).toStrictEqual({
        type: 'out',
        symbol: 'TRX',
        name: 'TRX',
        logo: null,
        value: '1',
        price: '0.315',
        assetType: 'NATIVE',
      });

      // ERC721 NFT in — value should be "1" for a single NFT
      expect(result?.estimatedChanges.assets[1]).toStrictEqual({
        type: 'in',
        symbol: 'SUN-V3-POS',
        name: 'Sunswap V3 Positions NFT-V1',
        logo: 'https://cdn.blockaid.io/nft/0x72DB65b2e023E4783D46023e7135c692E527F6CB/tron/sec/example',
        value: '1',
        price: null,
        assetType: 'ERC721',
      });
    });

    it('falls back to the asset type when symbol and name are missing', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'NATIVE',
                asset: {
                  type: 'NATIVE',
                  decimals: 6,
                },
                in: [
                  {
                    usd_price: '0.31',
                    summary: 'Receiving 1 TRX',
                    value: '1.0',

                    raw_value: '0xf4240',
                  },
                ],
                out: [],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result?.estimatedChanges.assets[0]).toMatchObject({
        symbol: 'NATIVE',
        name: 'NATIVE',
      });
    });

    it('maps ERC1155 asset changes with token_id and value', async () => {
      const mockApiResponse: SecurityAlertSimulationValidationResponse = {
        simulation: {
          status: 'Success',

          account_summary: {
            assets_diffs: [
              {
                asset_type: 'ERC1155',
                asset: {
                  type: 'ERC1155',
                  symbol: 'ITEM',
                  name: 'Game Item',
                },
                in: [],
                out: [
                  {
                    summary: 'Sending 5 Game Item',

                    token_id: '0x1',
                    value: '5',

                    arbitrary_collection_token: false,

                    usd_price: '10.00',
                  },
                ],
              },
            ],
          },
        },
        validation: {
          status: 'Success',

          result_type: 'Benign',
        },
      };

      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(mockApiResponse);
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result?.estimatedChanges.assets[0]).toStrictEqual({
        type: 'out',
        symbol: 'ITEM',
        name: 'Game Item',
        logo: null,
        value: '5',
        price: '10.00',
        assetType: 'ERC1155',
      });
    });
  });

  describe('failed transaction scan', () => {
    it('tracks the error', async () => {
      const error = new Error('Scan failed');

      const mockSecurityAlertsApiClient = createMockSecurityAlertsApiClient({
        simulation: { status: 'Success' },

        validation: { status: 'Success', result_type: 'Benign' },
      });
      vi.mocked(
        mockSecurityAlertsApiClient.scanTransaction,
      ).mockRejectedValueOnce(error);

      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      await service.scanTransaction({
        accountAddress: 'TExvJsxzPyAZ2NtkrWgNKnbLkpqnFJ73DT',
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://tronscan.on.btfs.io',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(mockTrackError).toHaveBeenCalledWith(error);
    });
  });

  describe('scan validation', () => {
    it.each([
      { response: {}, options: ['simulation', 'validation'] as const },
      {
        response: { simulation: { status: 'Success' as const } },
        options: ['validation'] as const,
      },
    ])(
      'treats missing requested results as an unavailable scan',
      async ({ response, options }) => {
        const trackError = createMockTrackError();
        const service = new TransactionScanService({
          securityAlertsApiClient: createMockSecurityAlertsApiClient(response),
          analyticsService: mockAnalyticsService,
          logger: mockLogger,
          trackError,
        });

        expect(
          await service.scanTransaction({
            accountAddress: mockAccount.address,
            transactionRawData: createWellFormedTransactionRawData(),
            origin: 'https://example.com',
            scope: Network.Mainnet,
            account: mockAccount,
            options: [...options],
          }),
        ).toBeNull();
        expect(trackError).toHaveBeenCalledWith(
          new Error(
            `No validation scan results returned for scope ${Network.Mainnet} and origin https://example.com`,
          ),
        );
      },
    );

    it('accepts a missing simulation result when only simulation was requested', async () => {
      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({}),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: createMockTrackError(),
      });

      expect(
        await service.scanTransaction({
          accountAddress: mockAccount.address,
          transactionRawData: createWellFormedTransactionRawData(),
          origin: 'https://example.com',
          scope: Network.Mainnet,
          options: ['simulation'],
        }),
      ).toMatchObject({ status: SecurityAlertsScanStatus.SUCCESS });
    });

    it('returns an error for malformed transactions', async () => {
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: { status: 'Success' },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: {
          ...createWellFormedTransactionRawData(),
          contract: [],
        },
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.ERROR,
        simulationStatus: SimulationStatus.Failed,
        error: { type: 'MALFORMED_TRANSACTION' },
      });
    });

    it('skips unsupported contract types', async () => {
      const mockSecurityAlertsApiClient = createMockSecurityAlertsApiClient({
        simulation: { status: 'Success' },
        validation: { status: 'Success', result_type: 'Benign' },
      });
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: {
          ...createWellFormedTransactionRawData(),
          contract: [
            {
              type: 'FreezeBalanceContract' as TronwebTypes.ContractType,
              parameter: {
                type_url: 'type.googleapis.com/protocol.FreezeBalanceContract',
                value: {
                  owner_address: `41${'a'.repeat(40)}`,
                  frozen_balance: 1000,
                },
              },
            },
          ],
        },
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.SUCCESS,
        simulationStatus: SimulationStatus.Skipped,
      });
      expect(
        mockSecurityAlertsApiClient.scanTransaction,
      ).not.toHaveBeenCalled();
    });

    it('posts the scan body extracted from the transaction data', async () => {
      const mockSecurityAlertsApiClient = createMockSecurityAlertsApiClient({
        simulation: { status: 'Success' },
        validation: { status: 'Success', result_type: 'Benign' },
      });
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
        options: ['validation'],
      });

      expect(mockSecurityAlertsApiClient.scanTransaction).toHaveBeenCalledWith({
        account_address: mockAccount.address,
        metadata: { domain: 'https://example.com' },
        data: {
          from: TronWeb.address.fromHex(`41${'a'.repeat(40)}`),
          to: TronWeb.address.fromHex(`41${'b'.repeat(40)}`),
          value: '0xf1b30',
        },
        options: ['validation'],
      });
    });

    it('ignores asset diffs without changes', async () => {
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: {
            status: 'Success',
            account_summary: {
              assets_diffs: [
                {
                  asset_type: 'NATIVE',
                  asset: { type: 'NATIVE', decimals: 6 },
                  in: [],
                  out: [],
                },
              ],
            },
          },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result?.estimatedChanges.assets).toStrictEqual([]);
    });

    it('accepts a response without a validation section when only simulation is requested', async () => {
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: { status: 'Success' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
        options: ['simulation'],
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.SUCCESS,
        validation: { type: null, reason: null },
      });
    });

    it('accepts a response without a simulation section', async () => {
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.SUCCESS,
        estimatedChanges: { assets: [] },
        error: null,
      });
    });

    it('does not treat a validation section with an error status as a scan error', async () => {
      // The Blockaid schema declares `validation.status` as always 'Success'
      // (even in the validation-error variant, which signals via
      // `result_type: 'Error'` instead), so the scan status must not depend
      // on it.
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: { status: 'Success' },
          validation: {
            status: 'Error',
            result_type: 'Benign',
          },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.SUCCESS,
        simulationStatus: SimulationStatus.Completed,
      });
    });

    it('maps an Error verdict to the validation error', async () => {
      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: { status: 'Success' },
          validation: {
            status: 'Success',
            result_type: 'Error',
            reason: 'validation_failed',
            description: 'The validation failed',
          },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: createMockTrackError(),
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        validation: {
          type: 'Error',
          reason: 'validation_failed',
          description: 'The validation failed',
        },
        validationError: {
          type: 'validation',
          code: 'validation_failed',
          message: 'The validation failed',
        },
        error: null,
      });
    });

    it('reports no validation error for a benign verdict', async () => {
      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: { status: 'Success' },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: createMockTrackError(),
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({ validationError: null });
    });

    it('maps a simulation error to the scan error', async () => {
      const mockTrackError = createMockTrackError();

      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: {
            status: 'Error',
            error: 'Insufficient funds',
            error_details: {
              code: 'GENERAL_INSUFFICIENT_FUNDS',
              category: 'REVERT',
            },
          },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.ERROR,
        simulationStatus: SimulationStatus.Failed,
        error: {
          type: null,
          code: 'GENERAL_INSUFFICIENT_FUNDS',
          message: 'Insufficient funds',
        },
      });
    });

    it('maps a simulation error without error details', async () => {
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: {
            status: 'Error',
            error: 'Simulation failed',
          },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.ERROR,
        simulationStatus: SimulationStatus.Failed,
        error: {
          type: null,
          code: null,
          message: 'Simulation failed',
        },
      });
    });

    it('maps a simulation error with only error details', async () => {
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: createMockSecurityAlertsApiClient({
          simulation: {
            status: 'Error',
            error_details: {
              code: 'GENERAL_INSUFFICIENT_FUNDS',
              category: 'REVERT',
            },
          },
          validation: { status: 'Success', result_type: 'Benign' },
        }),
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      const result = await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(result).toMatchObject({
        status: SecurityAlertsScanStatus.ERROR,
        simulationStatus: SimulationStatus.Failed,
        error: {
          type: null,
          code: 'GENERAL_INSUFFICIENT_FUNDS',
          message: null,
        },
      });
    });
  });

  describe('analytics', () => {
    const createService = (
      response: SecurityAlertSimulationValidationResponse,
    ): {
      service: TransactionScanService;
      mockSecurityAlertsApiClient: SecurityAlertsApiClient;
      mockTrackError: TrackErrorFn;
    } => {
      const mockSecurityAlertsApiClient =
        createMockSecurityAlertsApiClient(response);
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      return { service, mockSecurityAlertsApiClient, mockTrackError };
    };

    const scan = async (
      service: TransactionScanService,
    ): Promise<TransactionScanResult | null> =>
      service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
        account: mockAccount,
      });

    beforeEach(() => {
      vi.mocked(mockAnalyticsService.trackSecurityScanCompleted).mockClear();
      vi.mocked(mockAnalyticsService.trackSecurityAlertDetected).mockClear();
    });

    it.each([
      {
        options: ['validation'] as const,
        failure: 'missing',
        request: (): Promise<SecurityAlertSimulationValidationResponse> =>
          Promise.resolve({}),
      },
      {
        options: ['validation'] as const,
        failure: 'request',
        request: (): Promise<SecurityAlertSimulationValidationResponse> =>
          Promise.reject(new Error('Request failed')),
      },
    ])(
      'tracks a failed scan for $failure with $options',
      async ({ options, request }) => {
        const { service, mockSecurityAlertsApiClient } = createService({});
        vi.mocked(
          // eslint-disable-next-line jest/unbound-method
          mockSecurityAlertsApiClient.scanTransaction,
        ).mockImplementation(request);

        expect(
          await service.scanTransaction({
            accountAddress: mockAccount.address,
            transactionRawData: createWellFormedTransactionRawData(),
            origin: 'https://example.com',
            scope: Network.Mainnet,
            account: mockAccount,
            options: [...options],
          }),
        ).toBeNull();
        expect(
          vi.mocked(mockAnalyticsService.trackSecurityScanCompleted).mock.calls,
        ).toHaveLength(1);
      },
    );

    it('does not track a scan completed event when only simulation was requested and the request fails', async () => {
      const { service, mockSecurityAlertsApiClient } = createService({});
      vi.mocked(
        // eslint-disable-next-line jest/unbound-method
        mockSecurityAlertsApiClient.scanTransaction,
      ).mockRejectedValue(new Error('Request failed'));

      expect(
        await service.scanTransaction({
          accountAddress: mockAccount.address,
          transactionRawData: createWellFormedTransactionRawData(),
          origin: 'https://example.com',
          scope: Network.Mainnet,
          account: mockAccount,
          options: ['simulation'],
        }),
      ).toBeNull();

      // A simulation-only request is not a security scan, so a failed one is
      // reported as an error but not as a completed scan.
      expect(
        vi.mocked(mockAnalyticsService.trackSecurityScanCompleted).mock.calls,
      ).toHaveLength(0);
    });

    it('tracks a successful scan without alerts', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: { status: 'Success', result_type: 'Benign' },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        scanStatus: SecurityAlertsScanStatus.SUCCESS,
        hasSecurityAlerts: false,
      });
    });

    it('does not track analytics without an account', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: { status: 'Success', result_type: 'Benign' },
      });

      await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).not.toHaveBeenCalled();
      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });

    it('tracks detected security alerts', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: {
          status: 'Success',
          result_type: SecurityAlertResponse.Warning,
          reason: 'transfer_farming',
        },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        scanStatus: SecurityAlertsScanStatus.SUCCESS,
        hasSecurityAlerts: true,
      });
      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        securityAlertResponse: SecurityAlertResponse.Warning,
        securityAlertReason: 'transfer_farming',
        securityAlertDescription:
          "Security alert: Substantial transfer of the account's assets to untrusted entities",
      });
    });

    it('does not track a security alert when the validation section is absent', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ hasSecurityAlerts: false }),
      );
      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });

    it('tracks detected malicious alerts as malicious', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: {
          status: 'Success',
          result_type: SecurityAlertResponse.Malicious,
          reason: 'unfair_trade',
        },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ hasSecurityAlerts: true }),
      );
      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        securityAlertResponse: SecurityAlertResponse.Malicious,
        securityAlertReason: 'unfair_trade',
        securityAlertDescription:
          "Security alert: Unfair trade of assets, without adequate compensation to the owner's account",
      });
    });

    it('tracks malicious alerts without a reason as unknown-reason alerts', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: {
          status: 'Success',
          result_type: SecurityAlertResponse.Malicious,
        },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          securityAlertResponse: SecurityAlertResponse.Malicious,
          securityAlertReason: null,
          securityAlertDescription: 'Security alert: Unknown reason',
        }),
      );
    });

    it('does not track an error result type as a security alert', async () => {
      const { service } = createService({
        simulation: { status: 'Success' },
        validation: {
          status: 'Success',
          result_type: 'Error',
          error: 'Validation failed',
        },
      });

      await scan(service);

      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ hasSecurityAlerts: false }),
      );
      expect(
        mockAnalyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });

    it('tracks an error when the API returns an invalid result', async () => {
      const { service } = createService(
        null as unknown as SecurityAlertSimulationValidationResponse,
      );

      expect(await scan(service)).toBeNull();
      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        scanStatus: SecurityAlertsScanStatus.ERROR,
        hasSecurityAlerts: false,
      });
    });

    it('tracks an error when scanning throws', async () => {
      const error = new Error('Scan failed');
      const { service, mockSecurityAlertsApiClient, mockTrackError } =
        createService({
          simulation: { status: 'Success' },
          validation: { status: 'Success', result_type: 'Benign' },
        });
      vi.mocked(
        mockSecurityAlertsApiClient.scanTransaction,
      ).mockRejectedValueOnce(error);

      expect(await scan(service)).toBeNull();
      expect(mockTrackError).toHaveBeenCalledWith(error);
      expect(
        mockAnalyticsService.trackSecurityScanCompleted,
      ).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: Network.Mainnet,
        scanStatus: SecurityAlertsScanStatus.ERROR,
        hasSecurityAlerts: false,
      });
    });
  });

  describe('origin normalization', () => {
    const createService = (): {
      service: TransactionScanService;
      mockSecurityAlertsApiClient: SecurityAlertsApiClient;
    } => {
      const mockSecurityAlertsApiClient = createMockSecurityAlertsApiClient({
        simulation: { status: 'Success' },
        validation: { status: 'Success', result_type: 'Benign' },
      });
      const mockTrackError = createMockTrackError();
      const service = new TransactionScanService({
        securityAlertsApiClient: mockSecurityAlertsApiClient,
        analyticsService: mockAnalyticsService,
        logger: mockLogger,
        trackError: mockTrackError,
      });

      return { service, mockSecurityAlertsApiClient };
    };

    it('sends a non-dApp marker for the MetaMask origin', async () => {
      const { service, mockSecurityAlertsApiClient } = createService();

      await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: DEFAULT_METAMASK_ORIGIN,
        scope: Network.Mainnet,
      });

      expect(mockSecurityAlertsApiClient.scanTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { non_dapp: true },
        }),
      );
    });

    it('sends the dApp URL for dApp origins', async () => {
      const { service, mockSecurityAlertsApiClient } = createService();

      await service.scanTransaction({
        accountAddress: mockAccount.address,
        transactionRawData: createWellFormedTransactionRawData(),
        origin: 'https://example.com',
        scope: Network.Mainnet,
      });

      expect(mockSecurityAlertsApiClient.scanTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { domain: 'https://example.com' },
        }),
      );
    });
  });
});
