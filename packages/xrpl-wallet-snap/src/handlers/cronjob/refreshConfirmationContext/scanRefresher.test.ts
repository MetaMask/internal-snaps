import type { Mocked } from 'vitest';

import { KnownCaip2ChainId } from '../../../api';
import {
  KEYRING_ACCOUNT_TYPE,
  NATIVE_ASSET_NAME,
  NATIVE_ASSET_SYMBOL,
} from '../../../constants';
import type {
  TransactionScanResult,
  TransactionScanService,
} from '../../../services/transaction-scan';
import {
  AssetChangeDirection,
  TransactionScanOption,
  TransactionScanValidationType,
} from '../../../services/transaction-scan';
import {
  ConfirmationInterfaceKey,
  FetchStatus,
} from '../../../ui/confirmation/api';
import { logger } from '../../../utils/logger';
import { createConfirmationDataContext } from './__fixtures__/context.fixtures';
import type { ConfirmationDataContext } from './api';
import { ConfirmationContextRefresherKey } from './api';
import { ConfirmationScanRefresher } from './scanRefresher';

describe('ConfirmationScanRefresher', () => {
  const scope = KnownCaip2ChainId.Mainnet;
  const accountAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
  const securityScanRequest = {
    accountAddress,
    origin: 'https://example.com',
    scope,
    transaction: 'DEADBEEF',
  };
  const scanResult: TransactionScanResult = {
    status: 'SUCCESS',
    estimatedChanges: {
      assets: [
        {
          type: AssetChangeDirection.Out,
          value: '2',
          price: null,
          symbol: 'USDC',
          name: 'USD Coin',
          logo: null,
        },
      ],
    },
    validation: {
      type: TransactionScanValidationType.Benign,
      reason: null,
      description: null,
    },
    error: null,
    validationError: null,
  };

  function setup(): {
    refresher: ConfirmationScanRefresher;
    transactionScanService: Mocked<
      Pick<TransactionScanService, 'scanTransaction'>
    >;
  } {
    const transactionScanService: Mocked<
      Pick<TransactionScanService, 'scanTransaction'>
    > = {
      scanTransaction: vi.fn().mockResolvedValue(scanResult),
    };
    const refresher = new ConfirmationScanRefresher({
      logger,
      transactionScanService:
        transactionScanService as unknown as TransactionScanService,
    });

    return { refresher, transactionScanService };
  }

  function createScanContext(
    overrides: Partial<ConfirmationDataContext> = {},
  ): ConfirmationDataContext {
    return createConfirmationDataContext({
      interfaceKey: ConfirmationInterfaceKey.SignTransaction,
      preferences: {
        useSecurityAlerts: true,
        simulateOnChainActions: true,
      },
      securityScanRequest,
      securityScanning: true,
      remoteSimulation: true,
      scan: null,
      scanFetchStatus: FetchStatus.Fetching,
      ...overrides,
    });
  }

  function xrpChange(value: string): TransactionScanResult['estimatedChanges'] {
    return {
      assets: [
        {
          type: AssetChangeDirection.Out,
          value,
          price: null,
          symbol: NATIVE_ASSET_SYMBOL,
          name: NATIVE_ASSET_NAME,
          logo: null,
        },
      ],
    };
  }

  it('requests simulation and validation when both intents and both scan preferences are enabled', async () => {
    const { refresher, transactionScanService } = setup();

    const result = await refresher.refresh(createScanContext());

    expect(transactionScanService.scanTransaction).toHaveBeenCalledWith({
      ...securityScanRequest,
      options: [
        TransactionScanOption.Simulation,
        TransactionScanOption.Validation,
      ],
      accountType: undefined,
    });
    expect(result).toStrictEqual({
      result: {
        scan: scanResult,
        scanFetchStatus: FetchStatus.Fetched,
      },
      reschedule: true,
    });
  });

  it('passes the context account type for scan analytics', async () => {
    const { refresher, transactionScanService } = setup();

    await refresher.refresh(
      createScanContext({
        account: {
          type: KEYRING_ACCOUNT_TYPE,
          address: securityScanRequest.accountAddress,
        },
      }),
    );

    expect(transactionScanService.scanTransaction).toHaveBeenCalledWith({
      ...securityScanRequest,
      options: [
        TransactionScanOption.Simulation,
        TransactionScanOption.Validation,
      ],
      accountType: KEYRING_ACCOUNT_TYPE,
    });
  });

  it('requests simulation when remote simulation is enabled and on-chain simulation is allowed', async () => {
    const { refresher, transactionScanService } = setup();

    await refresher.refresh(
      createScanContext({
        remoteSimulation: true,
        securityScanning: true,
        preferences: {
          useSecurityAlerts: false,
          simulateOnChainActions: true,
        },
      }),
    );

    expect(transactionScanService.scanTransaction).toHaveBeenCalledWith({
      ...securityScanRequest,
      options: [TransactionScanOption.Simulation],
      accountType: undefined,
    });
  });

  it('requests only validation when remote simulation is disabled (local-simulation flow)', async () => {
    const { refresher, transactionScanService } = setup();

    await refresher.refresh(createScanContext({ remoteSimulation: false }));

    expect(transactionScanService.scanTransaction).toHaveBeenCalledWith({
      ...securityScanRequest,
      options: [TransactionScanOption.Validation],
      accountType: undefined,
    });
  });

  it('uses Blockaid estimated changes when remote simulation returns asset rows', async () => {
    const { refresher } = setup();
    const localEstimatedChanges = xrpChange('1');

    const result = await refresher.refresh(
      createScanContext({
        scan: {
          status: 'SUCCESS',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
      }),
    );

    expect(result).toStrictEqual({
      result: {
        scan: scanResult,
        scanFetchStatus: FetchStatus.Fetched,
      },
      reschedule: true,
    });
  });

  it('falls back to locally-derived estimated changes when Blockaid returns no asset rows', async () => {
    const { refresher, transactionScanService } = setup();
    const localEstimatedChanges = xrpChange('12.5');
    const emptyRemoteScan: TransactionScanResult = {
      ...scanResult,
      estimatedChanges: { assets: [] },
    };
    transactionScanService.scanTransaction.mockResolvedValueOnce(
      emptyRemoteScan,
    );

    const result = await refresher.refresh(
      createScanContext({
        scan: {
          status: 'SUCCESS',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
      }),
    );

    expect(result).toStrictEqual({
      result: {
        scan: {
          ...emptyRemoteScan,
          estimatedChanges: localEstimatedChanges,
        },
        scanFetchStatus: FetchStatus.Fetched,
      },
      reschedule: true,
    });
  });

  it('keeps the locally-seeded estimated changes for local-simulation flows even when the scan returns rows', async () => {
    const { refresher } = setup();
    const localEstimatedChanges = xrpChange('7');

    const result = await refresher.refresh(
      createScanContext({
        remoteSimulation: false,
        scan: {
          status: 'SUCCESS',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
      }),
    );

    expect(result).toStrictEqual({
      result: {
        scan: { ...scanResult, estimatedChanges: localEstimatedChanges },
        scanFetchStatus: FetchStatus.Fetched,
      },
      reschedule: true,
    });
  });

  it('returns error status preserving estimated changes when scan returns null', async () => {
    const { refresher, transactionScanService } = setup();
    transactionScanService.scanTransaction.mockResolvedValueOnce(null);
    const localEstimatedChanges = xrpChange('1');

    const result = await refresher.refresh(
      createScanContext({
        preferences: {
          useSecurityAlerts: true,
          simulateOnChainActions: false,
        },
        scan: {
          status: 'SUCCESS',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
      }),
    );

    expect(result).toStrictEqual({
      result: {
        scan: {
          status: 'ERROR',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
        scanFetchStatus: FetchStatus.Error,
      },
      reschedule: false,
    });
  });

  it('returns an error scan and does not reschedule when the scan throws', async () => {
    const { refresher, transactionScanService } = setup();
    transactionScanService.scanTransaction.mockRejectedValueOnce(
      new Error('scan down'),
    );
    const localEstimatedChanges = xrpChange('1');

    const result = await refresher.refresh(
      createScanContext({
        scan: {
          status: 'SUCCESS',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
      }),
    );

    expect(result).toStrictEqual({
      result: {
        scan: {
          status: 'ERROR',
          estimatedChanges: localEstimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
        scanFetchStatus: FetchStatus.Error,
      },
      reschedule: false,
    });
  });

  it('fetches when only simulateOnChainActions is enabled and remote simulation is requested', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        createScanContext({
          remoteSimulation: true,
          preferences: {
            useSecurityAlerts: false,
            simulateOnChainActions: true,
          },
        }),
      ),
    ).toBe(true);
  });

  it('does not fetch when simulateOnChainActions is enabled but remote simulation is not requested', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        createScanContext({
          remoteSimulation: false,
          preferences: {
            useSecurityAlerts: false,
            simulateOnChainActions: true,
          },
        }),
      ),
    ).toBe(false);
  });

  it('does not fetch when the previous scan already failed', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        createScanContext({ scanFetchStatus: FetchStatus.Error }),
      ),
    ).toBe(false);
  });

  it('does not fetch when securityScanRequest is missing', () => {
    const { refresher } = setup();

    expect(
      refresher.shouldFetch(
        createScanContext({
          securityScanRequest: undefined,
        }),
      ),
    ).toBe(false);
  });

  it('does not recover when the scan is not fetching', () => {
    const { refresher } = setup();

    expect(
      refresher.recoveryResult(
        createScanContext({ scanFetchStatus: FetchStatus.Fetched }),
      ),
    ).toBeNull();
  });

  it('writes recovery error when scan prefs are enabled but request is missing', () => {
    const { refresher } = setup();

    expect(
      refresher.recoveryResult(
        createScanContext({
          securityScanRequest: undefined,
        }),
      ),
    ).toStrictEqual({
      result: {
        scan: null,
        scanFetchStatus: FetchStatus.Error,
      },
      reschedule: false,
    });
  });

  it('uses the scan refresher key', () => {
    const { refresher } = setup();
    expect(refresher.key).toBe(ConfirmationContextRefresherKey.Scan);
  });
});
