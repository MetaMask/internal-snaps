import type { Infer } from '@metamask/superstruct';
import {
  boolean,
  enums,
  nonempty,
  nullable,
  optional,
  record,
  string,
  type,
  union,
} from '@metamask/superstruct';
import type { Json } from '@metamask/utils';

import {
  KnownCaip19IouAssetStruct,
  KnownCaip19MptAssetStruct,
  KnownCaip19Slip44IdStruct,
} from '../../../api';
import {
  SecurityScanRequestStruct,
  TransactionScanResultStruct,
} from '../../../services/transaction-scan';

/** Mirrors {@link FetchStatus} values without importing UI (avoids circular init). */
const FetchStatusValues = ['initial', 'fetching', 'fetched', 'error'] as const;

/**
 * Context slice required to refresh token spot prices while a confirmation is open.
 */
export const ContextWithPricesStruct = type({
  tokenPrices: record(
    union([
      KnownCaip19MptAssetStruct,
      KnownCaip19IouAssetStruct,
      KnownCaip19Slip44IdStruct,
    ]),
    nullable(string()),
  ),
  tokenPricesFetchStatus: enums([...FetchStatusValues]),
  currency: nonempty(string()),
});

export type ContextWithPrices = Infer<typeof ContextWithPricesStruct>;

const SecurityScanPreferencesStruct = type({
  useSecurityAlerts: boolean(),
  simulateOnChainActions: boolean(),
});

/**
 * Context slice required to refresh the Blockaid security scan while a
 * confirmation is open.
 */
export const ContextWithSecurityScanStruct = type({
  preferences: SecurityScanPreferencesStruct,
  scan: optional(nullable(TransactionScanResultStruct)),
  scanFetchStatus: enums([...FetchStatusValues]),
  securityScanRequest: optional(SecurityScanRequestStruct),
  // Render-time intents the scan refresher uses to pick Blockaid options,
  // decoupled from the interface key:
  // - securityScanning: request remote validation (gated by useSecurityAlerts)
  // - remoteSimulation: request remote simulation (gated by simulateOnChainActions)
  securityScanning: boolean(),
  remoteSimulation: boolean(),
});

export type ContextWithSecurityScan = Infer<
  typeof ContextWithSecurityScanStruct
>;

/** Identifies which confirmation context refreshers to run for a cron cycle. */
export const ConfirmationContextRefresherKey = {
  Prices: 'prices',
  Scan: 'scan',
  Transaction: 'transaction',
} as const;

export type ConfirmationContextRefresherKey =
  (typeof ConfirmationContextRefresherKey)[keyof typeof ConfirmationContextRefresherKey];

export const ConfirmationContextRefresherKeyStruct = enums(
  Object.values(ConfirmationContextRefresherKey),
);

/**
 * Context the handler passes to refreshers.
 */
export type ConfirmationDataContext = Record<string, Json> & ContextWithPrices;

/** Outcome of one refresher cycle. `null` means no work was needed. */
export type ConfirmationContextRefreshResult = {
  result: Record<string, Json>;
  /** Vote to schedule another refresh cycle. */
  reschedule: boolean;
  /**
   * When true, omit the security scan this cycle and do not auto-reschedule.
   * Other refreshers may still run (e.g. prices). The UI may call
   * `scheduleBackgroundEvent` again after the user fixes an in-dialog issue
   * (e.g. adds a destinationTag for requireDestTag recovery).
   */
  pause?: boolean;
} | null;

/**
 * Whether a refresher outcome should pause auto-cron (omit further reschedule
 * and, for the transaction refresher, omit Scan this cycle).
 *
 * @param result - One refresher cycle result.
 * @returns True when auto-refresh should pause.
 */
export function shouldPauseRefresh(
  result: ConfirmationContextRefreshResult,
): boolean {
  return result?.pause === true;
}

/**
 * Contract for a single background data source (prices, security scan, …).
 */
export type IConfirmationContextRefresher = {
  /** Stable id used in cron params to select this refresher. */
  readonly key: ConfirmationContextRefresherKey;

  /**
   * Returns whether this cycle should call.
   * When false, the handler uses {@link IConfirmationContextRefresher.recoveryResult} instead.
   */
  shouldFetch: (ctx: ConfirmationDataContext) => boolean;

  /**
   * Patch applied when {@link IConfirmationContextRefresher.shouldFetch} is false
   * (e.g. clear a stuck loading state). Return `null` when the context is already settled.
   */
  recoveryResult: (
    ctx: ConfirmationDataContext,
  ) => ConfirmationContextRefreshResult;

  /**
   * Fetches fresh data when {@link IConfirmationContextRefresher.shouldFetch} is true.
   */
  refresh: (
    ctx: ConfirmationDataContext,
  ) => Promise<ConfirmationContextRefreshResult>;

  /**
   * Returns false when this refresher cannot safely read `ctx` (missing or
   * malformed fields). Only enabled refreshers (by key) are validated and run.
   */
  isValidContext: (ctx: Record<string, Json>) => boolean;
};

/** Composed refreshers passed into the confirmation context handler. */
export type ConfirmationContextRefreshers =
  readonly IConfirmationContextRefresher[];
