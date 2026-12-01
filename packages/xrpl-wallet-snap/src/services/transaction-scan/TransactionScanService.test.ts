import type {
  AnalyticsService,
  SecurityAlertsApiClient,
} from '@metamask/snap-networks-utils';
import { SecurityAlertsScanStatus } from '@metamask/snap-networks-utils';
import type { Mocked } from 'vitest';
import { encode } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { KEYRING_ACCOUNT_TYPE } from '../../constants';
import { xrpIcon } from '../../ui/images';
import { toCaip19IouAssetId, toCaip19MptAssetId } from '../../utils';
import { logger } from '../../utils/logger';
import { getIconUrl } from '../asset-metadata/utils';
import {
  insufficientBalanceResponse,
  noTrustlineResponse,
  successPaymentMptResponse,
  successPaymentUsdcResponse,
  successPaymentXrpResponse,
  successSwapXrpToUsdcResponse,
} from './__mocks__/security-alerts-api-response.fixture';
import {
  AssetChangeDirection,
  TransactionScanErrorId,
  TransactionScanOption,
  TransactionScanValidationType,
} from './api';
import type { XrplTransactionScanResponse } from './api';
import { TransactionScanService } from './TransactionScanService';

const FIXTURE_ACCOUNT_ADDRESS = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const USDC_ISSUER = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const MPT_ISSUANCE_ID = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';

/**
 * Builds a valid Payment hex blob for scan request fixtures.
 *
 * @returns Encoded XRPL transaction hex.
 */
function buildValidTransactionHex(): string {
  return encode({
    TransactionType: 'Payment',
    Account: FIXTURE_ACCOUNT_ADDRESS,
    Destination: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
    Amount: '1000000',
    Fee: '12',
    Sequence: 1,
  });
}

describe('TransactionScanService', () => {
  const scanParams = {
    accountAddress: FIXTURE_ACCOUNT_ADDRESS,
    origin: 'https://example.com',
    scope: KnownCaip2ChainId.Mainnet,
    transaction: buildValidTransactionHex(),
    options: [
      TransactionScanOption.Simulation,
      TransactionScanOption.Validation,
    ],
  };

  function setup() {
    const securityAlertsApiClient: Mocked<
      Pick<SecurityAlertsApiClient, 'scanTransaction'>
    > = {
      scanTransaction: vi.fn(),
    };
    const analyticsService: Mocked<
      Pick<
        AnalyticsService,
        'trackSecurityScanCompleted' | 'trackSecurityAlertDetected'
      >
    > = {
      trackSecurityScanCompleted: vi.fn(),
      trackSecurityAlertDetected: vi.fn(),
    };
    const mockTrackError =
      vi.fn<(error: unknown) => Promise<string | undefined>>();
    const service = new TransactionScanService({
      securityAlertsApiClient:
        securityAlertsApiClient as unknown as SecurityAlertsApiClient,
      analyticsService: analyticsService as unknown as AnalyticsService,
      logger,
      trackError: mockTrackError,
    });

    return {
      service,
      securityAlertsApiClient,
      analyticsService,
      mockTrackError,
    };
  }

  describe('security alerts API fixtures', () => {
    it('maps insufficient balance simulation revert', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        insufficientBalanceResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toMatchObject({
        status: 'ERROR',
        estimatedChanges: { assets: [] },
        validation: null,
        error: {
          type: 'simulation',
          code: TransactionScanErrorId.InsufficientBalance,
          message: insufficientBalanceResponse.simulation.error,
        },
        validationError: {
          type: 'validation',
          message: 'Simulation failed',
        },
      });
    });

    it('maps no trustline simulation revert', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        noTrustlineResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toMatchObject({
        status: 'ERROR',
        estimatedChanges: { assets: [] },
        validation: null,
        error: {
          type: 'simulation',
          code: TransactionScanErrorId.NoTrustline,
          message: noTrustlineResponse.simulation.error,
        },
        validationError: {
          type: 'validation',
          message: 'Simulation failed',
        },
      });
    });

    it('maps XRP to USDC swap simulation and benign validation', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        successSwapXrpToUsdcResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toStrictEqual({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'XRP',
              name: 'XRP',
              logo: xrpIcon,
              value: '2',
              price: 0.36,
            },
            {
              type: AssetChangeDirection.In,
              symbol: 'USDC',
              name: 'USDC',
              logo: getIconUrl(
                toCaip19IouAssetId(
                  KnownCaip2ChainId.Mainnet,
                  'USDC',
                  USDC_ISSUER,
                ),
              ),
              value: '1',
              price: 1,
            },
          ],
        },
        validation: {
          type: TransactionScanValidationType.Benign,
          reason: '',
          description: null,
        },
        error: null,
        validationError: null,
      });
    });

    it('maps native XRP payment simulation', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        successPaymentXrpResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toStrictEqual({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'XRP',
              name: 'XRP',
              logo: xrpIcon,
              value: '1',
              price: 0.18,
            },
          ],
        },
        validation: {
          type: TransactionScanValidationType.Benign,
          reason: '',
          description: null,
        },
        error: null,
        validationError: null,
      });
    });

    it('maps IOU USDC payment with sub-unit amount', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        successPaymentUsdcResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toStrictEqual({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'USDC',
              name: 'USDC',
              logo: getIconUrl(
                toCaip19IouAssetId(
                  KnownCaip2ChainId.Mainnet,
                  'USDC',
                  USDC_ISSUER,
                ),
              ),
              value: '0.000001',
              price: 0,
            },
          ],
        },
        validation: {
          type: TransactionScanValidationType.Benign,
          reason: '',
          description: null,
        },
        error: null,
        validationError: null,
      });
    });

    it('maps MPT token payment with token decimals', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        successPaymentMptResponse,
      );

      const result = await service.scanTransaction(scanParams);

      expect(result).toStrictEqual({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'SolvBTC',
              name: 'Solv BTC',
              logo: getIconUrl(
                toCaip19MptAssetId(KnownCaip2ChainId.Mainnet, MPT_ISSUANCE_ID),
              ),
              value: '0.00000001',
              price: 0,
            },
          ],
        },
        validation: {
          type: TransactionScanValidationType.Benign,
          reason: '',
          description: null,
        },
        error: null,
        validationError: null,
      });
    });
  });

  it('preserves simulation and security validation errors independently', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue(
      insufficientBalanceResponse,
    );

    const result = await service.scanTransaction(scanParams);

    expect(result?.error).toMatchObject({
      type: 'simulation',
      code: TransactionScanErrorId.InsufficientBalance,
    });
    expect(result?.validationError).toMatchObject({
      type: 'validation',
      message: 'Simulation failed',
    });
  });

  it('maps API simulation errors with machine-readable codes', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: {
        status: 'Error',
        error: 'insufficient_balance',
      },
      validation: null,
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'ERROR',
      error: {
        type: 'simulation',
        code: 'insufficient_balance',
        message: 'insufficient_balance',
      },
    });
  });

  it('stores a validation failure separately when no simulation error occurs', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: null,
      validation: { status: 'Error', error: 'Validation unavailable' },
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'ERROR',
      error: null,
      validationError: {
        type: 'validation',
        message: 'Validation unavailable',
      },
    });
  });

  it('returns error when requested scan results are missing', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: null,
      validation: null,
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'ERROR',
      validationError: {
        type: 'response',
        code: 'empty',
        message: 'No scan results returned',
      },
    });
  });

  it('preserves successful partial scan results when another requested result is missing', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: null,
      validation: {
        status: 'Success',
        result_type: TransactionScanValidationType.Benign,
      },
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toStrictEqual({
      status: 'SUCCESS',
      estimatedChanges: {
        assets: [],
      },
      validation: {
        type: TransactionScanValidationType.Benign,
        reason: null,
        description: null,
      },
      error: null,
      validationError: null,
    });
  });

  it('errors when validation is missing even if simulation succeeded', async () => {
    const { service, securityAlertsApiClient } = setup();
    // Drop the security verdict while keeping simulation asset changes.
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      ...successPaymentXrpResponse,
      validation: null,
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'ERROR',
      error: null,
      validationError: null,
      estimatedChanges: {
        assets: [
          {
            type: AssetChangeDirection.Out,
            symbol: 'XRP',
            value: '1',
          },
        ],
      },
      validation: null,
    });
  });

  it('drops Blockaid description so the banner uses MetaMask generic copy', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: null,
      validation: {
        status: 'Success',
        result_type: TransactionScanValidationType.Malicious,
        reason: 'OTHER',
        classification: 'other',
        description:
          'Gaining account rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe is classified as xrpl_expert_malicious',
      },
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'SUCCESS',
      validation: {
        type: TransactionScanValidationType.Malicious,
        reason: 'OTHER',
        description: null,
      },
    });
  });

  it('keeps free-form API errors as messages instead of codes', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockResolvedValue({
      simulation: {
        status: 'Error',
        error: 'Could not simulate transaction: account not found',
      },
      validation: null,
    });

    const result = await service.scanTransaction(scanParams);

    expect(result).toMatchObject({
      status: 'ERROR',
      error: {
        type: 'simulation',
        code: TransactionScanErrorId.InvalidTransaction,
        message: 'Could not simulate transaction: account not found',
      },
    });
  });

  it('returns null when the client throws', async () => {
    const { service, securityAlertsApiClient } = setup();
    securityAlertsApiClient.scanTransaction.mockRejectedValue(
      new Error('network error'),
    );

    const result = await service.scanTransaction(scanParams);
    expect(result).toBeNull();
  });

  describe('preflight validation', () => {
    it('returns an invalid transaction error when the blob cannot be decoded', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [],
          },
          assets_diffs: {},
        },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: 'not-a-transaction',
      });

      expect(result).toMatchObject({
        status: 'SUCCESS',
        error: {
          type: 'simulation',
          code: TransactionScanErrorId.InvalidTransaction,
          message: 'Invalid transaction blob',
        },
      });
    });

    it('does not report a preflight error when the blob decodes', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [],
          },
          assets_diffs: {},
        },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: buildValidTransactionHex(),
      });

      expect(result).toMatchObject({
        status: 'SUCCESS',
        error: null,
        validationError: null,
      });
    });

    it('skips preflight when simulation is not requested', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: null,
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: 'not-a-transaction',
        options: [TransactionScanOption.Validation],
      });

      expect(result).toMatchObject({
        status: 'SUCCESS',
        error: null,
        validationError: null,
      });
    });

    it('prioritizes simulation revert over preflight invalid-blob error', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        insufficientBalanceResponse,
      );

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: 'not-a-transaction',
      });

      expect(result?.error).toMatchObject({
        type: 'simulation',
        code: TransactionScanErrorId.InsufficientBalance,
      });
    });

    it('prioritizes preflight invalid-blob over validation error', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [],
          },
          assets_diffs: {},
        },
        validation: {
          status: 'Error',
          error: 'Simulation failed',
        },
      });

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: 'not-a-transaction',
      });

      expect(result?.error).toMatchObject({
        type: 'simulation',
        code: TransactionScanErrorId.InvalidTransaction,
        message: 'Invalid transaction blob',
      });
      expect(result?.validationError).toMatchObject({
        type: 'validation',
        message: 'Simulation failed',
      });
    });

    it('returns estimated changes when preflight reports invalid blob but simulation succeeds', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(
        successPaymentXrpResponse,
      );

      const result = await service.scanTransaction({
        ...scanParams,
        transaction: 'not-a-transaction',
      });

      expect(result).toMatchObject({
        status: 'SUCCESS',
        error: {
          code: TransactionScanErrorId.InvalidTransaction,
        },
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'XRP',
              value: '1',
            },
          ],
        },
      });
    });
  });

  describe('estimated change mapping', () => {
    it('omits unsupported asset types from estimated changes', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [],
          },
          assets_diffs: {
            [FIXTURE_ACCOUNT_ADDRESS]: [
              {
                asset: {
                  type: 'POOL_SHARE',
                },
                asset_type: 'POOL_SHARE',
                in: null,
                out: {
                  usd_price: 1,
                  summary: 'Sent pool share',
                  value: 1,
                  raw_value: 1000000,
                },
              },
              {
                asset: {
                  type: 'NATIVE',
                  code: 'XRP',
                },
                asset_type: 'NATIVE',
                in: null,
                out: {
                  usd_price: 0.18,
                  summary: 'Sent 1 XRP',
                  value: 1,
                  raw_value: 1000000,
                },
              },
            ],
          },
        },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction(scanParams);

      expect(result).toMatchObject({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'XRP',
              name: 'XRP',
              logo: xrpIcon,
              value: '1',
              price: 0.18,
            },
          ],
        },
      });
    });

    it('returns null when the response body fails schema validation', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Unexpected',
        },
        validation: null,
      });

      const result = await service.scanTransaction(scanParams);

      expect(result).toBeNull();
    });

    it('reads signer diffs from assets_diffs instead of account_summary', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [
              {
                asset: {
                  type: 'NATIVE',
                  code: 'XRP',
                },
                asset_type: 'NATIVE',
                in: null,
                out: {
                  usd_price: 0.18,
                  summary: 'Sent 1 XRP',
                  value: 1,
                  raw_value: 1000000,
                },
              },
            ],
          },
          assets_diffs: {},
        },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction(scanParams);

      expect(result).toMatchObject({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [],
        },
      });
    });

    it('maps both in and out when present on the same asset diff entry', async () => {
      const { service, securityAlertsApiClient } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: {
          status: 'Success',
          account_summary: {
            account_assets_diffs: [],
          },
          assets_diffs: {
            [FIXTURE_ACCOUNT_ADDRESS]: [
              {
                asset: {
                  type: 'NATIVE',
                  code: 'XRP',
                },
                asset_type: 'NATIVE',
                in: {
                  usd_price: 0.18,
                  summary: 'Received 1 XRP',
                  value: 1,
                  raw_value: 1000000,
                },
                out: {
                  usd_price: 0.36,
                  summary: 'Sent 2 XRP',
                  value: 2,
                  raw_value: 2000000,
                },
              },
            ],
          },
        },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction(scanParams);

      expect(result).toMatchObject({
        status: 'SUCCESS',
        estimatedChanges: {
          assets: [
            {
              type: AssetChangeDirection.Out,
              symbol: 'XRP',
              value: '2',
              price: 0.36,
            },
            {
              type: AssetChangeDirection.In,
              symbol: 'XRP',
              value: '1',
              price: 0.18,
            },
          ],
        },
      });
    });
  });

  describe('analytics', () => {
    const accountType = KEYRING_ACCOUNT_TYPE;

    const benignResponse = {
      simulation: {
        status: 'Success',
        account_summary: { account_assets_diffs: [] },
      },
      validation: {
        status: 'Success',
        result_type: TransactionScanValidationType.Benign,
      },
    } as unknown as XrplTransactionScanResponse;

    it('tracks a successful security scan when only simulation fails', async () => {
      const { service, securityAlertsApiClient, analyticsService } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        simulation: { status: 'Error', error: 'insufficient_balance' },
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Benign,
        },
      });

      const result = await service.scanTransaction({
        ...scanParams,
        accountType,
      });

      expect(result).toMatchObject({
        status: 'SUCCESS',
        error: { type: 'simulation' },
      });
      expect(analyticsService.trackSecurityScanCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          scanStatus: 'SUCCESS',
          hasSecurityAlerts: false,
        }),
      );
    });

    it.each([{ status: 'Error' as const, error: 'unavailable' }, null])(
      'tracks an error when requested security validation fails or is missing: %s',
      async (validation) => {
        const { service, securityAlertsApiClient, analyticsService } = setup();
        securityAlertsApiClient.scanTransaction.mockResolvedValue({
          simulation: {
            status: 'Success',
            account_summary: { account_assets_diffs: [] },
            assets_diffs: {},
          },
          validation,
        });

        const result = await service.scanTransaction({
          ...scanParams,
          accountType,
        });

        expect(result?.status).toBe('ERROR');
        expect(
          analyticsService.trackSecurityScanCompleted,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            scanStatus: 'ERROR',
            hasSecurityAlerts: false,
          }),
        );
      },
    );

    it.each([
      {
        scenario: 'simulation error',
        request: (): ReturnType<SecurityAlertsApiClient['scanTransaction']> =>
          Promise.resolve({
            simulation: { status: 'Error', error: 'insufficient_balance' },
            validation: null,
          }),
      },
      {
        scenario: 'request failure',
        request: (): ReturnType<SecurityAlertsApiClient['scanTransaction']> =>
          Promise.reject(new Error('network error')),
      },
    ])(
      'does not track a security scan for simulation-only $scenario',
      async ({ request }) => {
        const { service, securityAlertsApiClient, analyticsService } = setup();
        securityAlertsApiClient.scanTransaction.mockImplementation(request);

        await service.scanTransaction({
          ...scanParams,
          accountType,
          options: [TransactionScanOption.Simulation],
        });

        expect(
          analyticsService.trackSecurityScanCompleted,
        ).not.toHaveBeenCalled();
        expect(
          analyticsService.trackSecurityAlertDetected,
        ).not.toHaveBeenCalled();
      },
    );

    it('tracks scan completed without alerts for benign scans', async () => {
      const { service, securityAlertsApiClient, analyticsService } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(benignResponse);

      const result = await service.scanTransaction({
        ...scanParams,
        accountType,
      });

      expect(result).toMatchObject({ status: 'SUCCESS' });
      expect(analyticsService.trackSecurityScanCompleted).toHaveBeenCalledWith({
        origin: scanParams.origin,
        accountType,
        chainIdCaip: scanParams.scope,
        scanStatus: 'SUCCESS',
        hasSecurityAlerts: false,
      });
      expect(
        analyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });

    it('tracks scan completed and alert detected for warning scans', async () => {
      const { service, securityAlertsApiClient, analyticsService } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue({
        ...benignResponse,
        validation: {
          status: 'Success',
          result_type: TransactionScanValidationType.Warning,
          reason: 'unfair_trade',
        },
      } as unknown);

      const result = await service.scanTransaction({
        ...scanParams,
        accountType,
      });

      expect(result).toMatchObject({
        validation: { type: TransactionScanValidationType.Warning },
      });
      expect(analyticsService.trackSecurityScanCompleted).toHaveBeenCalledWith({
        origin: scanParams.origin,
        accountType,
        chainIdCaip: scanParams.scope,
        scanStatus: 'SUCCESS',
        hasSecurityAlerts: true,
      });
      expect(analyticsService.trackSecurityAlertDetected).toHaveBeenCalledWith({
        origin: scanParams.origin,
        accountType,
        chainIdCaip: scanParams.scope,
        securityAlertResponse: TransactionScanValidationType.Warning,
        securityAlertReason: 'unfair_trade',
        securityAlertDescription:
          "Security alert: Unfair trade of assets, without adequate compensation to the owner's account",
      });
    });

    it('does not track analytics when no account is provided', async () => {
      const { service, securityAlertsApiClient, analyticsService } = setup();
      securityAlertsApiClient.scanTransaction.mockResolvedValue(benignResponse);

      await service.scanTransaction(scanParams);

      expect(
        analyticsService.trackSecurityScanCompleted,
      ).not.toHaveBeenCalled();
      expect(
        analyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });

    it('tracks scan completed with error status when the scan fails', async () => {
      const {
        service,
        securityAlertsApiClient,
        analyticsService,
        mockTrackError,
      } = setup();
      securityAlertsApiClient.scanTransaction.mockRejectedValue(
        new Error('Network error'),
      );

      const result = await service.scanTransaction({
        ...scanParams,
        accountType,
      });

      expect(result).toBeNull();
      expect(mockTrackError).toHaveBeenCalled();
      expect(analyticsService.trackSecurityScanCompleted).toHaveBeenCalledWith({
        origin: scanParams.origin,
        accountType,
        chainIdCaip: scanParams.scope,
        scanStatus: SecurityAlertsScanStatus.ERROR,
        hasSecurityAlerts: false,
      });
      expect(
        analyticsService.trackSecurityAlertDetected,
      ).not.toHaveBeenCalled();
    });
  });
});
