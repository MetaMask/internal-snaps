import { TransactionStatus, TransactionType } from '@metamask/keyring-api';

import { mockLogger } from '../../utils/logger/__mocks__/Logger';
import {
  AnalyticsService,
  SecurityEventType,
  toAnalyticsEventStatus,
  TransactionEventType,
} from './AnalyticsService';
import type {
  SnapTrackEventRequest,
  TrackEventCapableProvider,
} from './AnalyticsService';

describe('AnalyticsService', () => {
  const request = vi.fn();
  const provider = { request } as TrackEventCapableProvider;
  const trackError = vi.fn();
  const analytics = new AnalyticsService({
    getSnapProvider: (): TrackEventCapableProvider => provider,
    logger: mockLogger,
    trackError,
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    [
      'trackTransactionAdded',
      TransactionEventType.TransactionAdded,
      'Snap transaction added',
      'unapproved',
    ],
    [
      'trackTransactionRejected',
      TransactionEventType.TransactionRejected,
      'Snap transaction rejected',
      'rejected',
    ],
    [
      'trackTransactionApproved',
      TransactionEventType.TransactionApproved,
      'Snap transaction approved',
      'submitted',
    ],
    [
      'trackTransactionSubmitted',
      TransactionEventType.TransactionSubmitted,
      'Snap transaction submitted',
      'submitted',
    ],
  ] as const)('tracks %s', async (method, event, message, status) => {
    await analytics[method]({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event,
          properties: {
            message,
            origin: 'https://example.com',
            referrer: 'https://example.com',
            source: 'dapp',
            account_type: 'eip155:eoa',
            chain_id_caip: 'eip155:1',
            status,
          },
        },
      },
    });
  });

  it.each([
    [
      'trackTransactionAdded',
      TransactionEventType.TransactionAdded,
      'Snap transaction added',
      'unapproved',
    ],
    [
      'trackTransactionRejected',
      TransactionEventType.TransactionRejected,
      'Snap transaction rejected',
      'rejected',
    ],
    [
      'trackTransactionApproved',
      TransactionEventType.TransactionApproved,
      'Snap transaction approved',
      'submitted',
    ],
    [
      'trackTransactionSubmitted',
      TransactionEventType.TransactionSubmitted,
      'Snap transaction submitted',
      'submitted',
    ],
  ] as const)(
    'tracks %s with a transaction type',
    async (method, event, message, status) => {
      await analytics[method]({
        origin: 'metamask',
        accountType: 'bip122:p2wpkh',
        chainIdCaip: 'bip122:000000000019d6689c085ae165831e93',
        transactionType: TransactionType.Send,
      });

      expect(request).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event,
            properties: {
              message,
              origin: 'metamask',
              referrer: 'metamask',
              source: 'user',
              account_type: 'bip122:p2wpkh',
              chain_id_caip: 'bip122:000000000019d6689c085ae165831e93',
              status,
              transaction_type: 'simpleSend',
            },
          },
        },
      });
    },
  );

  it('tracks finalized transactions with optional transaction details', async () => {
    await analytics.trackTransactionFinalized({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
      transactionStatus: TransactionStatus.Confirmed,
      transactionType: TransactionType.Send,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: TransactionEventType.TransactionFinalized,
          properties: {
            message: 'Snap transaction finalized',
            origin: 'https://example.com',
            referrer: 'https://example.com',
            source: 'dapp',
            account_type: 'eip155:eoa',
            chain_id_caip: 'eip155:1',
            status: 'confirmed',
            transaction_type: 'simpleSend',
          },
        },
      },
    });
  });

  it('tracks finalized transactions without optional transaction details', async () => {
    await analytics.trackTransactionFinalized({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
    });

    const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
    expect(call.params.event.properties).not.toHaveProperty(
      'transaction_status',
    );
    expect(call.params.event.properties).not.toHaveProperty('transaction_type');
  });

  it.each([
    [TransactionEventType.TransactionAdded, 'unapproved'],
    [TransactionEventType.TransactionApproved, 'submitted'],
    [TransactionEventType.TransactionRejected, 'rejected'],
    [TransactionEventType.TransactionSubmitted, 'submitted'],
    // Events outside the transaction lifecycle have no implied status.
    ['Transaction Received', undefined],
  ])('reports the status %s implies as %s', (event, expected) => {
    expect(toAnalyticsEventStatus(event)).toBe(expected);
  });

  it.each([
    ['metamask', 'user'],
    // A background job is wallet-internal, not a dapp request.
    ['cron', 'user'],
    ['https://dapp.example.com', 'dapp'],
  ])('reports the origin %s as source %s', async (origin, source) => {
    await analytics.trackTransactionAdded({
      origin,
      accountType: 'tron:eoa',
      chainIdCaip: 'tron:728126428',
    });

    const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
    expect(call.params.event.properties).toHaveProperty('source', source);
  });

  it.each(['metamask', 'cron', 'https://dapp.example.com'])(
    'reports the origin %s as referrer',
    async (origin) => {
      await analytics.trackTransactionAdded({
        origin,
        accountType: 'tron:eoa',
        chainIdCaip: 'tron:728126428',
      });

      const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
      expect(call.params.event.properties).toHaveProperty('referrer', origin);
    },
  );

  it.each([
    // The EVM clients report a plain transfer as `simpleSend`; the Keyring enum
    // calls it `send`, which the shared events do not declare.
    [TransactionType.Send, 'simpleSend'],
    [TransactionType.StakeDeposit, 'stake:deposit'],
    [TransactionType.TokenApprove, 'token:approve'],
  ])(
    'reports the transaction type %s as %s',
    async (transactionType, expected) => {
      await analytics.trackTransactionAdded({
        origin: 'metamask',
        accountType: 'tron:eoa',
        chainIdCaip: 'tron:728126428',
        transactionType,
      });

      const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
      expect(call.params.event.properties).toHaveProperty(
        'transaction_type',
        expected,
      );
    },
  );

  it.each([
    [TransactionStatus.Confirmed, 'confirmed'],
    [TransactionStatus.Failed, 'failed'],
    [TransactionStatus.Submitted, 'submitted'],
    // `unconfirmed` has no value of its own on the shared events, and must not
    // be reported as `confirmed` because the settlement has not happened yet.
    [TransactionStatus.Unconfirmed, 'submitted'],
  ])(
    'reports the finalized status %s as %s',
    async (transactionStatus, expected) => {
      await analytics.trackTransactionFinalized({
        origin: 'https://example.com',
        accountType: 'eip155:eoa',
        chainIdCaip: 'eip155:1',
        transactionStatus,
      });

      const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
      expect(call.params.event.properties).toHaveProperty('status', expected);
      expect(call.params.event.properties).not.toHaveProperty(
        'transaction_status',
      );
    },
  );

  it.each([
    [
      'trackTransactionAdded',
      TransactionEventType.TransactionAdded,
      'Snap transaction added',
      'unapproved',
    ],
    [
      'trackTransactionRejected',
      TransactionEventType.TransactionRejected,
      'Snap transaction rejected',
      'rejected',
    ],
    [
      'trackTransactionApproved',
      TransactionEventType.TransactionApproved,
      'Snap transaction approved',
      'submitted',
    ],
    [
      'trackTransactionSubmitted',
      TransactionEventType.TransactionSubmitted,
      'Snap transaction submitted',
      'submitted',
    ],
  ] as const)(
    'tracks %s with security fields',
    async (method, event, message, status) => {
      await analytics[method]({
        origin: 'https://example.com',
        accountType: 'eip155:eoa',
        chainIdCaip: 'eip155:1',
        securityAlertResponse: 'Malicious',
        securityAlertReason: 'honeypot',
        securityAlertDescription: 'Security alert: honeypot',
      });

      expect(request).toHaveBeenCalledWith({
        method: 'snap_trackEvent',
        params: {
          event: {
            event,
            properties: {
              message,
              origin: 'https://example.com',
              referrer: 'https://example.com',
              source: 'dapp',
              account_type: 'eip155:eoa',
              chain_id_caip: 'eip155:1',
              status,
              security_alert_response: 'Malicious',
              security_alert_reason: 'honeypot',
              security_alert_description: 'Security alert: honeypot',
            },
          },
        },
      });
    },
  );

  it('tracks finalized transactions with security fields', async () => {
    await analytics.trackTransactionFinalized({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
      transactionStatus: TransactionStatus.Confirmed,
      securityAlertResponse: 'Loading',
      securityAlertReason: 'NotApplicable',
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: TransactionEventType.TransactionFinalized,
          properties: {
            message: 'Snap transaction finalized',
            origin: 'https://example.com',
            referrer: 'https://example.com',
            source: 'dapp',
            account_type: 'eip155:eoa',
            chain_id_caip: 'eip155:1',
            status: 'confirmed',
            security_alert_response: 'Loading',
            security_alert_reason: 'NotApplicable',
          },
        },
      },
    });
  });

  it('omits security fields from transaction events when none are provided', async () => {
    await analytics.trackTransactionApproved({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
    });

    const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
    const { properties } = call.params.event;
    expect(properties).not.toHaveProperty('security_alert_response');
    expect(properties).not.toHaveProperty('security_alert_reason');
    expect(properties).not.toHaveProperty('security_alert_description');
  });

  it('tracks detected security alerts', async () => {
    await analytics.trackSecurityAlertDetected({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
      securityAlertResponse: 'malicious',
      securityAlertReason: null,
      securityAlertDescription: 'Known malicious address',
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: SecurityEventType.SecurityAlertDetected,
          properties: {
            message: 'Snap security alert detected',
            origin: 'https://example.com',
            referrer: 'https://example.com',
            source: 'dapp',
            account_type: 'eip155:eoa',
            chain_id_caip: 'eip155:1',
            security_alert_response: 'malicious',
            security_alert_reason: null,
            security_alert_description: 'Known malicious address',
          },
        },
      },
    });
  });

  it('tracks completed security scans', async () => {
    await analytics.trackSecurityScanCompleted({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
      scanStatus: 'success',
      hasSecurityAlerts: false,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: SecurityEventType.SecurityScanCompleted,
          properties: {
            message: 'Snap security scan completed',
            origin: 'https://example.com',
            referrer: 'https://example.com',
            source: 'dapp',
            account_type: 'eip155:eoa',
            chain_id_caip: 'eip155:1',
            scan_status: 'success',
            has_security_alerts: false,
          },
        },
      },
    });
  });

  it('does not emit transaction_type on security events', async () => {
    // `SecurityAlertDetectedEventProperties` and
    // `SecurityScanCompletedEventProperties` must not advertise
    // `transactionType`, otherwise a type-valid caller value is discarded.
    await analytics.trackSecurityScanCompleted({
      origin: 'https://example.com',
      accountType: 'eip155:eoa',
      chainIdCaip: 'eip155:1',
      scanStatus: 'success',
      hasSecurityAlerts: false,
      // @ts-expect-error - transactionType is not a security event property.
      transactionType: TransactionType.Send,
    });

    const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
    expect(call.params.event.properties).not.toHaveProperty('transaction_type');
  });

  it('tracks WebSocket connection failures', async () => {
    await analytics.trackWebSocketConnectionClosedNotCleanly({
      origin: 'metamask',
      code: 1006,
      reason: null,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'WebSocket Connection Closed Not Cleanly',
          properties: {
            message: 'Snap WebSocket connection closed not cleanly',
            origin: 'metamask',
            code: 1006,
            reason: null,
          },
        },
      },
    });
  });

  it('passes the caller account type through on transaction lifecycle events', async () => {
    await analytics.trackTransactionAdded({
      origin: 'https://dapp.example.com',
      accountType: 'tron:eoa',
      chainIdCaip: 'tron:728126428',
    });

    const call = request.mock.calls[0]?.[0] as SnapTrackEventRequest;
    expect(call.params.event.properties).toMatchObject({
      account_type: 'tron:eoa',
      chain_id_caip: 'tron:728126428',
      origin: 'https://dapp.example.com',
    });
  });

  it('tracks arbitrary events', async () => {
    await analytics.trackEvent('Custom Event', { value: 42 });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'Custom Event',
          properties: { value: 42 },
        },
      },
    });
  });

  it('tracks a slow service as Snap Service Degraded', async () => {
    await analytics.trackServiceDegraded({
      service: 'stellar_horizon',
      chainIdCaip: 'stellar:pubnet',
      type: 'slow_success',
      durationMs: 6000,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'Snap Service Degraded',
          properties: {
            message: 'Snap service degraded',
            service: 'stellar_horizon',
            chain_id_caip: 'stellar:pubnet',
            type: 'slow_success',
            duration_ms: 6000,
          },
        },
      },
    });
  });

  it('tracks a service that used up its retries as Snap Service Degraded', async () => {
    await analytics.trackServiceDegraded({
      service: 'price_api',
      type: 'retries_exhausted',
      retryReason: 'non_successful_http_status',
      httpStatus: 503,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'Snap Service Degraded',
          properties: {
            message: 'Snap service degraded',
            service: 'price_api',
            type: 'retries_exhausted',
            retry_reason: 'non_successful_http_status',
            http_status: 503,
          },
        },
      },
    });
  });

  it('tracks Snap Service Unavailable', async () => {
    await analytics.trackServiceUnavailable({
      service: 'solana_rpc',
      chainIdCaip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      httpStatus: 503,
    });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'Snap Service Unavailable',
          properties: {
            message: 'Snap service unavailable',
            service: 'solana_rpc',
            chain_id_caip: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
            http_status: 503,
          },
        },
      },
    });
  });

  it('tracks Snap Service Unavailable without the optional properties', async () => {
    await analytics.trackServiceUnavailable({ service: 'token_api' });

    expect(request).toHaveBeenCalledWith({
      method: 'snap_trackEvent',
      params: {
        event: {
          event: 'Snap Service Unavailable',
          properties: {
            message: 'Snap service unavailable',
            service: 'token_api',
          },
        },
      },
    });
  });

  it('reports and logs tracking failures without throwing', async () => {
    const error = new Error('Tracking failed');
    request.mockRejectedValueOnce(error);

    expect(
      await analytics.trackEvent('Custom Event', { value: 42 }),
    ).toBeUndefined();

    expect(trackError).toHaveBeenCalledWith(error);
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[AnalyticsService]',
      'Failed to track event',
      {
        error,
        event: 'Custom Event',
        properties: { value: 42 },
      },
    );
  });

  it('does not throw when reporting a tracking failure also fails', async () => {
    request.mockRejectedValueOnce(new Error('Tracking failed'));
    trackError.mockRejectedValueOnce(new Error('Error tracking failed'));

    expect(
      await analytics.trackEvent('Custom Event', { value: 42 }),
    ).toBeUndefined();

    expect(mockLogger.error).toHaveBeenCalledWith(
      '[AnalyticsService]',
      'Failed to report analytics error',
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });
});
