import type { SecurityAlertResponse } from '@metamask/snap-networks-utils';
import type { GetPreferencesResult } from '@metamask/snaps-sdk';
import { enums } from '@metamask/superstruct';

import type {
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip2ChainId,
} from '../../api';
import type { LocalizedMessage } from '../../utils';

/** Confirmation UI fetch lifecycle for prices, scans, and transaction re-validation. */
export const FetchStatus = {
  Initial: 'initial',
  Fetching: 'fetching',
  Fetched: 'fetched',
  Error: 'error',
} as const;

export type FetchStatus = (typeof FetchStatus)[keyof typeof FetchStatus];

/** Display fee row data. */
export type FeeData = {
  assetId: KnownCaip19AssetIdOrSlip44Id | string;
  symbol: string;
  iconUrl: string;
  amount: string;
};

/** Spot prices keyed by asset id. UI-local; not the refresher struct. */
export type ConfirmationTokenPrices = Record<string, string | null>;

/** Scan validation slice used by banners and malicious-ack gating. */
export type ConfirmationScanValidation = {
  type: SecurityAlertResponse | null;
  reason?: string | null;
  description?: string | null;
};

/** Scan error slice used by confirmation alerts. */
export type ConfirmationScanError = {
  type: string | null;
  code?: string | null;
  message?: string | null;
};

/** Estimated balance-change asset row for confirmation UI. */
export type ConfirmationEstimatedChangeAsset = {
  type: 'in' | 'out';
  value: string | null;
  symbol: string;
  logo: string | null;
  name?: string;
  price?: number | null;
};

/**
 * Scan fields the confirmation UI reads. Broader service scan results remain
 * structurally assignable at the controller / render boundary.
 */
export type ConfirmationScanDisplay = {
  estimatedChanges?: {
    assets: ConfirmationEstimatedChangeAsset[];
  } | null;
  validation?: ConfirmationScanValidation | null;
  error?: ConfirmationScanError | null;
  validationError?: ConfirmationScanError | null;
} | null;

export const ConfirmationInterfaceKey = {
  ChangeTrustlineOptIn: 'ChangeTrustlineOptIn',
  ChangeTrustlineOptOut: 'ChangeTrustlineOptOut',
  ChangeMptOptIn: 'ChangeMptOptIn',
  ChangeMptOptOut: 'ChangeMptOptOut',
  SignTransaction: 'SignTransaction',
  ConfirmSendTransaction: 'ConfirmSendTransaction',
} as const;

export type ConfirmationInterfaceKey =
  (typeof ConfirmationInterfaceKey)[keyof typeof ConfirmationInterfaceKey];

export const ConfirmationInterfaceKeyStruct = enums(
  Object.values(ConfirmationInterfaceKey),
);

/**
 * Shared props every confirmation view reads. Intentionally UI-local — no
 * refresher structs or service account/metadata types.
 */
export type ConfirmationViewBaseProps = {
  preferences: GetPreferencesResult;
  locale: string;
  scope: KnownCaip2ChainId;
  networkImage: string | null;
  origin: string | null;
  tokenPrices: ConfirmationTokenPrices;
  tokenPricesFetchStatus?: FetchStatus;
  scan: ConfirmationScanDisplay;
  scanFetchStatus?: FetchStatus;
  transactionsFetchStatus?: FetchStatus;
  errorMessage?: LocalizedMessage;
  destinationTag?: string;
};

/**
 * Cross-cutting confirmation context injected by {@link ConfirmationUXController}
 * before the caller's `renderContext` is merged in. Wider than view props so
 * interface state (ack screens, refresh ids, etc.) can live on the same bag.
 */
export type ConfirmationBaseProps = Partial<ConfirmationViewBaseProps> & {
  preferences: GetPreferencesResult;
  locale: string;
  scope: KnownCaip2ChainId;
  networkImage: string | null;
  origin: string;
  feeData?: FeeData;
  currency?: string;
  // Locale key for the validation banner subtitle. When omitted, the banner
  // falls back to `confirmation.txnError.generic`.
  errorMessage?: LocalizedMessage;
  // Identifies the active view so shared event handlers (e.g. the malicious
  // acknowledgement screen) can re-render the correct confirmation.
  interfaceKey?: ConfirmationInterfaceKey;
  // True while the malicious acknowledgement screen is shown over the confirmation.
  acknowledgementScreen?: boolean;
  // Whether the user has checked the "I acknowledge the risk" box on that screen.
  acknowledged?: boolean;
  // True while the destinationTag edit screen is shown over send confirmation.
  destinationTagScreen?: boolean;
  // Saved destinationTag for the pending send (UI-owned; not on confirmSend RPC params).
  destinationTag?: string;
  // In-progress destinationTag edit text (not committed until Save succeeds).
  destinationTagDraft?: string | null;
  // Locale key for destinationTag validation errors on the edit screen.
  destinationTagError?: LocalizedMessage | null;
  /**
   * Pending `snap_scheduleBackgroundEvent` id for confirmation context refresh.
   * Stored so callers can cancel-and-replace (bitcoin send-flow pattern) instead
   * of stacking parallel refresh chains (e.g. DestinationTagEdit Save vs open cron).
   */
  backgroundEventId?: string;
  /**
   * Preference- and flow-enabled refresher keys resolved at dialog open.
   * DestinationTagEdit Save reuses this snapshot for restart.
   */
  enabledRefresherKeys?: string[];
};
