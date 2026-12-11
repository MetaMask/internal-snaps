import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import type { Json } from '@metamask/snaps-sdk';

import type { TrackErrorFn } from '../../utils/errors';
import type {
  FetchPolicyRetryReason,
  FetchPolicyService,
} from '../../utils/fetchPolicy/createFetchPolicy';
import type { Logger } from '../../utils/logger/Logger';
import { DEFAULT_METAMASK_ORIGIN } from '../../utils/originPermissions/createOriginPermissions';
import type { TransactionSecurityProperties } from '../security-alerts/utils';

export const TransactionEventType = {
  TransactionAdded: 'Transaction Added',
  TransactionRejected: 'Transaction Rejected',
  TransactionApproved: 'Transaction Approved',
  TransactionSubmitted: 'Transaction Submitted',
  TransactionFinalized: 'Transaction Finalized',
} as const;

export type TransactionEventType =
  (typeof TransactionEventType)[keyof typeof TransactionEventType];

export const SecurityEventType = {
  SecurityAlertDetected: 'Security Alert Detected',
  SecurityScanCompleted: 'Security Scan Completed',
} as const;

/**
 * Maps a Keyring transaction status onto the `status` values the shared
 * transaction events use.
 *
 * The lifecycle events carry `status`, whose declared values are
 * `unapproved | submitted | confirmed | dropped | failed | rejected`. The
 * Keyring enum adds `unconfirmed`, which those events have no value for, so it
 * is reported as `submitted`: both mean the transaction is on chain but not yet
 * final.
 *
 * @param status - The Keyring transaction status.
 * @returns The `status` to report on the event.
 */
export function toAnalyticsStatus(status: `${TransactionStatus}`): string {
  switch (status) {
    case TransactionStatus.Unconfirmed:
      return TransactionStatus.Submitted;
    default:
      return status;
  }
}

/**
 * Maps a Keyring transaction type onto the `transaction_type` value the shared
 * transaction events declare.
 *
 * The EVM clients report `simpleSend` for a plain transfer. The Keyring enum
 * calls the same operation `send`, and `send` is not one of the values the
 * shared events declare, so a Snap send was reported under a name the events do
 * not describe. Every other Keyring value is reported as-is.
 *
 * @param transactionType - The Keyring transaction type.
 * @returns The `transaction_type` to report on the event.
 */
export function toAnalyticsTransactionType(
  transactionType: `${TransactionType}`,
): string {
  switch (transactionType) {
    case TransactionType.Send:
      return 'simpleSend';
    default:
      return transactionType;
  }
}

/**
 * Origin reported for a transaction that a Snap background job discovered
 * rather than a user or a dapp.
 */
export const CRON_ORIGIN = 'cron';

/**
 * Reports who started a transaction, and the origin it came from.
 *
 * The EVM clients classify the origin as `user` when it is MetaMask and `dapp`
 * otherwise, and report the raw origin as `referrer`. A Snap additionally
 * reports `cron` for work a background job discovered. That is wallet-internal
 * rather than a dapp request, so it is reported as `user`: classifying it as
 * `dapp` would put routine background syncs into dapp attribution.
 *
 * `referrer` is always the origin, including for the `metamask` and `cron`
 * pseudo-origins, matching the EVM clients, which report MetaMask as its own
 * referrer too.
 *
 * @param origin - The origin that triggered the transaction.
 * @returns The `source` and `referrer` fields to merge into an event.
 */
export function toAnalyticsOrigin(origin: string): {
  source: string;
  referrer: string;
} {
  const isDapp = origin !== DEFAULT_METAMASK_ORIGIN && origin !== CRON_ORIGIN;

  return {
    source: isDapp ? 'dapp' : 'user',
    referrer: origin,
  };
}

/**
 * Values reported as `status` on each lifecycle event, before a transaction
 * reaches a final state.
 *
 * The lifecycle events are shared with the EVM clients, which report the
 * transaction state on every step: `unapproved` on "Transaction Added",
 * `submitted` on "Transaction Submitted" and so on. A Snap does not track that
 * state, so it reports the value the step implies instead, which keeps the
 * events aligned without asking every emitter for a status they do not have.
 *
 * These are written as literals rather than `TransactionStatus` members because
 * the Keyring enum has no `unapproved` or `rejected`, and it is the shared
 * event values, not the Keyring ones, that the property declares.
 *
 * "Transaction Approved" reports `submitted` because `approved` is not one of
 * the values the shared events declare. It is the only step whose implied value
 * has to be approximated.
 */
const TRANSACTION_EVENT_STATUS = {
  [TransactionEventType.TransactionAdded]: 'unapproved',
  [TransactionEventType.TransactionApproved]: 'submitted',
  [TransactionEventType.TransactionRejected]: 'rejected',
  [TransactionEventType.TransactionSubmitted]: 'submitted',
} as const satisfies Record<
  Exclude<
    TransactionEventType,
    typeof TransactionEventType.TransactionFinalized
  >,
  string
>;

/**
 * Reports the `status` implied by a lifecycle event, for an emitter that builds
 * its own payload instead of going through {@link AnalyticsService}.
 *
 * Returns `undefined` for an event that has no implied status, which is the case
 * for events outside the transaction lifecycle, such as "Transaction Received".
 * Those events carry no `status` at all.
 *
 * See {@link TRANSACTION_EVENT_STATUS} for why each step has the value it does.
 *
 * @param event - The lifecycle event being tracked.
 * @returns The `status` to report on the event, or `undefined` when it has none.
 */
export function toAnalyticsEventStatus(
  event: Exclude<
    TransactionEventType,
    typeof TransactionEventType.TransactionFinalized
  >,
): string;
export function toAnalyticsEventStatus(event: string): string | undefined;
export function toAnalyticsEventStatus(event: string): string | undefined {
  return TRANSACTION_EVENT_STATUS[
    event as keyof typeof TRANSACTION_EVENT_STATUS
  ];
}

export type SecurityEventType =
  (typeof SecurityEventType)[keyof typeof SecurityEventType];

export type SnapTrackEventRequest = {
  method: 'snap_trackEvent';
  params: {
    event: {
      event: string;
      properties: Record<string, Json>;
    };
  };
};

export type TrackEventCapableProvider = {
  request: (args: SnapTrackEventRequest) => Promise<unknown>;
};

export type AnalyticsServiceOptions<
  TProvider extends TrackEventCapableProvider = TrackEventCapableProvider,
> = {
  getSnapProvider: () => TProvider;
  logger: Logger;
  trackError: TrackErrorFn;
};

/**
 * Fields shared by every event tied to an account on a chain.
 */
export type AccountEventProperties = {
  origin: string;
  accountType: string;
  chainIdCaip: string;
};

/**
 * Properties of a transaction lifecycle event.
 *
 * `transactionType` is the optional classification of the transaction. The
 * security verdict fields are optional and omitted when the transaction has no
 * stored verdict.
 *
 * Security events intentionally do not extend this type: they are not tied to a
 * transaction classification, so advertising `transactionType` there would let
 * callers pass a value that is silently discarded.
 */
export type TransactionEventProperties = AccountEventProperties & {
  transactionType?: `${TransactionType}`;
} & TransactionSecurityProperties;

export type TransactionFinalizedEventProperties = TransactionEventProperties & {
  /** Final status, in the `status` values the shared transaction events use. */
  transactionStatus?: `${TransactionStatus}`;
};

export type SecurityAlertDetectedEventProperties = AccountEventProperties & {
  securityAlertResponse: string;
  securityAlertReason: string | null;
  securityAlertDescription: string;
};

export type SecurityScanCompletedEventProperties = AccountEventProperties & {
  scanStatus: string;
  hasSecurityAlerts: boolean;
};

export type WebSocketConnectionClosedEventProperties = {
  origin: string;
  code: number;
  reason: string | null;
};

export type ServiceUnavailableEventProperties = {
  service: FetchPolicyService;
  chainIdCaip?: string;
  httpStatus?: number;
};

export type ServiceDegradedEventProperties =
  ServiceUnavailableEventProperties & {
    type: 'slow_success' | 'retries_exhausted';
    retryReason?: FetchPolicyRetryReason;
    durationMs?: number;
  };

/**
 * Converts security verdict properties to the snake_case event payload. Only
 * the fields that are set are included.
 *
 * @param properties - The security verdict properties.
 * @returns The payload fields to merge into a transaction event.
 */
function toSecurityEventProperties(
  properties: TransactionSecurityProperties,
): Record<string, Json> {
  const {
    securityAlertResponse,
    securityAlertReason,
    securityAlertDescription,
  } = properties;

  const hasResponse = securityAlertResponse !== undefined;
  const hasReason = securityAlertReason !== undefined;
  const hasDescription = securityAlertDescription !== undefined;

  return {
    ...(hasResponse ? { security_alert_response: securityAlertResponse } : {}),
    ...(hasReason ? { security_alert_reason: securityAlertReason } : {}),
    ...(hasDescription
      ? { security_alert_description: securityAlertDescription }
      : {}),
  };
}

/**
 * Tracks common network Snap analytics events.
 */
export class AnalyticsService<
  TProvider extends TrackEventCapableProvider = TrackEventCapableProvider,
> {
  readonly #getSnapProvider: () => TProvider;

  readonly #logger: Logger;

  readonly #trackError: TrackErrorFn;

  constructor({
    getSnapProvider,
    logger,
    trackError,
  }: AnalyticsServiceOptions<TProvider>) {
    this.#getSnapProvider = getSnapProvider;
    this.#logger = logger.withPrefix('[AnalyticsService]');
    this.#trackError = trackError;
  }

  /**
   * Track an event in MetaMask analytics.
   *
   * Tracking and error-reporting failures are logged but never interrupt the
   * user flow.
   *
   * @param event - Event name.
   * @param properties - Event properties.
   */
  async trackEvent(
    event: string,
    properties: Record<string, Json>,
  ): Promise<void> {
    try {
      await this.#getSnapProvider().request({
        method: 'snap_trackEvent',
        params: {
          event: {
            event,
            properties,
          },
        },
      });
    } catch (error) {
      try {
        await this.#trackError(error);
      } catch (trackingError) {
        this.#logger.error('Failed to report analytics error', {
          error: trackingError,
        });
      }

      this.#logger.error('Failed to track event', {
        error,
        event,
        properties,
      });
    }
  }

  /**
   * Track a "Transaction Added" event when a transaction confirmation is shown.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async trackTransactionAdded(
    properties: TransactionEventProperties,
  ): Promise<void> {
    await this.#trackTransactionEvent(
      TransactionEventType.TransactionAdded,
      'Snap transaction added',
      properties,
    );
  }

  /**
   * Track a "Transaction Rejected" event when the user rejects a transaction.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async trackTransactionRejected(
    properties: TransactionEventProperties,
  ): Promise<void> {
    await this.#trackTransactionEvent(
      TransactionEventType.TransactionRejected,
      'Snap transaction rejected',
      properties,
    );
  }

  /**
   * Track a "Transaction Approved" event when a transaction is approved.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async trackTransactionApproved(
    properties: TransactionEventProperties,
  ): Promise<void> {
    await this.#trackTransactionEvent(
      TransactionEventType.TransactionApproved,
      'Snap transaction approved',
      properties,
    );
  }

  /**
   * Track a "Transaction Submitted" event when a transaction is broadcast.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async trackTransactionSubmitted(
    properties: TransactionEventProperties,
  ): Promise<void> {
    await this.#trackTransactionEvent(
      TransactionEventType.TransactionSubmitted,
      'Snap transaction submitted',
      properties,
    );
  }

  /**
   * Track a "Transaction Finalized" event when a transaction reaches a final state.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionStatus - Optional final transaction status.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async trackTransactionFinalized({
    origin,
    accountType,
    chainIdCaip,
    transactionStatus,
    transactionType,
    ...securityProperties
  }: TransactionFinalizedEventProperties): Promise<void> {
    await this.trackEvent(TransactionEventType.TransactionFinalized, {
      message: 'Snap transaction finalized',
      origin,
      ...toAnalyticsOrigin(origin),
      account_type: accountType,
      chain_id_caip: chainIdCaip,
      ...(transactionStatus === undefined
        ? {}
        : { status: toAnalyticsStatus(transactionStatus) }),
      ...(transactionType === undefined
        ? {}
        : { transaction_type: toAnalyticsTransactionType(transactionType) }),
      ...toSecurityEventProperties(securityProperties),
    });
  }

  /**
   * Track a "Security Alert Detected" event when a malicious or warning
   * transaction is detected.
   *
   * @deprecated Verdicts are sent on the transaction lifecycle events through
   * the security fields of `TransactionEventProperties`. This event will be
   * removed in a future release.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.securityAlertResponse - The type of security alert.
   * @param properties.securityAlertReason - The reason for the security alert.
   * @param properties.securityAlertDescription - Human-readable description of the alert.
   */
  async trackSecurityAlertDetected({
    origin,
    accountType,
    chainIdCaip,
    securityAlertResponse,
    securityAlertReason,
    securityAlertDescription,
  }: SecurityAlertDetectedEventProperties): Promise<void> {
    await this.trackEvent(SecurityEventType.SecurityAlertDetected, {
      message: 'Snap security alert detected',
      origin,
      ...toAnalyticsOrigin(origin),
      account_type: accountType,
      chain_id_caip: chainIdCaip,
      security_alert_response: securityAlertResponse,
      security_alert_reason: securityAlertReason,
      security_alert_description: securityAlertDescription,
    });
  }

  /**
   * Track a "Security Scan Completed" event when a transaction security scan
   * finishes.
   *
   * @deprecated Verdicts are sent on the transaction lifecycle events through
   * the security fields of `TransactionEventProperties`. This event will be
   * removed in a future release.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.scanStatus - The status of the scan.
   * @param properties.hasSecurityAlerts - Whether security alerts were detected.
   */
  async trackSecurityScanCompleted({
    origin,
    accountType,
    chainIdCaip,
    scanStatus,
    hasSecurityAlerts,
  }: SecurityScanCompletedEventProperties): Promise<void> {
    await this.trackEvent(SecurityEventType.SecurityScanCompleted, {
      message: 'Snap security scan completed',
      origin,
      ...toAnalyticsOrigin(origin),
      account_type: accountType,
      chain_id_caip: chainIdCaip,
      scan_status: scanStatus,
      has_security_alerts: hasSecurityAlerts,
    });
  }

  /**
   * Track a "WebSocket Connection Closed Not Cleanly" event when a Snap
   * WebSocket disconnects without a clean close.
   *
   * @param properties - Event properties.
   * @param properties.origin - The origin of the connection.
   * @param properties.code - The WebSocket close code.
   * @param properties.reason - The close reason, if any.
   */
  async trackWebSocketConnectionClosedNotCleanly({
    origin,
    code,
    reason,
  }: WebSocketConnectionClosedEventProperties): Promise<void> {
    await this.trackEvent('WebSocket Connection Closed Not Cleanly', {
      message: 'Snap WebSocket connection closed not cleanly',
      origin,
      code,
      reason,
    });
  }

  /**
   * Track a "Snap Service Degraded" event when an upstream service call is
   * slow or uses up its retries.
   *
   * @param properties - Event properties.
   * @param properties.service - The upstream service.
   * @param properties.chainIdCaip - The CAIP-2 chain ID, if any.
   * @param properties.type - Whether the call was slow or used up its retries.
   * @param properties.retryReason - Why the last attempt failed, if it did.
   * @param properties.durationMs - How long a slow call took.
   * @param properties.httpStatus - The HTTP status of the last attempt, if any.
   */
  async trackServiceDegraded({
    service,
    chainIdCaip,
    type,
    retryReason,
    durationMs,
    httpStatus,
  }: ServiceDegradedEventProperties): Promise<void> {
    await this.trackEvent('Snap Service Degraded', {
      message: 'Snap service degraded',
      service,
      ...(chainIdCaip === undefined ? {} : { chain_id_caip: chainIdCaip }),
      type,
      ...(retryReason === undefined ? {} : { retry_reason: retryReason }),
      ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
      ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
    });
  }

  /**
   * Track a "Snap Service Unavailable" event when the circuit breaker of an
   * upstream service opens.
   *
   * @param properties - Event properties.
   * @param properties.service - The upstream service.
   * @param properties.chainIdCaip - The CAIP-2 chain ID, if any.
   * @param properties.httpStatus - The HTTP status of the failure that opened
   * the circuit, if any.
   */
  async trackServiceUnavailable({
    service,
    chainIdCaip,
    httpStatus,
  }: ServiceUnavailableEventProperties): Promise<void> {
    await this.trackEvent('Snap Service Unavailable', {
      message: 'Snap service unavailable',
      service,
      ...(chainIdCaip === undefined ? {} : { chain_id_caip: chainIdCaip }),
      ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
    });
  }

  /**
   * Track a transaction lifecycle event.
   *
   * Centralizes the shared payload so the common properties only have to change
   * in one place. `transaction_type` is added only when the emitting Snap could
   * classify the transaction.
   *
   * @param event - Event name.
   * @param message - Human-readable event message.
   * @param properties - Event properties.
   * @param properties.origin - The origin of the request.
   * @param properties.accountType - The type of account.
   * @param properties.chainIdCaip - The CAIP-2 chain ID.
   * @param properties.transactionType - Optional transaction type.
   * @param properties.securityAlertResponse - Optional security verdict. Omitted when no verdict is stored.
   * @param properties.securityAlertReason - Optional Blockaid reason. Omitted for `Benign`.
   * @param properties.securityAlertDescription - Optional Blockaid description. Omitted when the response has none.
   */
  async #trackTransactionEvent(
    event: Exclude<
      TransactionEventType,
      typeof TransactionEventType.TransactionFinalized
    >,
    message: string,
    {
      origin,
      accountType,
      chainIdCaip,
      transactionType,
      ...securityProperties
    }: TransactionEventProperties,
  ): Promise<void> {
    await this.trackEvent(event, {
      message,
      origin,
      ...toAnalyticsOrigin(origin),
      account_type: accountType,
      chain_id_caip: chainIdCaip,
      status: TRANSACTION_EVENT_STATUS[event],
      ...(transactionType === undefined
        ? {}
        : { transaction_type: toAnalyticsTransactionType(transactionType) }),
      ...toSecurityEventProperties(securityProperties),
    });
  }
}
