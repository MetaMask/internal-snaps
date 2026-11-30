import type { Infer } from '@metamask/superstruct';
import {
  array,
  enums,
  literal,
  nonempty,
  nullable,
  number,
  optional,
  record,
  string,
  type,
  union,
  unknown,
} from '@metamask/superstruct';

import { KnownCaip2ChainId } from '../../api';

/**
 * TransactionScanErrorId
 *
 * Error IDs for the transaction scan.
 * These are used to map error messages to localized messages for the transaction alert.
 *
 * Values are lowercase and punctuation-free so they match the normalized API
 * error codes looked up in {@link ConfirmationAlerts} (`ERROR_MESSAGE_IDS`).
 *
 * @see packages/xrpl-wallet-snap/src/ui/confirmation/components/ConfirmationAlerts.tsx
 */
export const TransactionScanErrorId = {
  InsufficientBalance: 'insufficientbalance',
  InsufficientFunds: 'insufficientfunds',
  InvalidTransaction: 'invalidtransaction',
  InvalidAddress: 'invalidaddress',
  NoTrustline: 'notrustline',
  TransactionExpired: 'transactionexpired',
} as const;

export type TransactionScanErrorId =
  (typeof TransactionScanErrorId)[keyof typeof TransactionScanErrorId];

/** TransactionScanOption - Options for the transaction scan. */
export const TransactionScanOption = {
  Simulation: 'simulation',
  Validation: 'validation',
} as const;

export type TransactionScanOption =
  (typeof TransactionScanOption)[keyof typeof TransactionScanOption];

/** TransactionScanValidationType */
export const TransactionScanValidationType = {
  Benign: 'Benign',
  Warning: 'Warning',
  Malicious: 'Malicious',
} as const;

export type TransactionScanValidationType =
  (typeof TransactionScanValidationType)[keyof typeof TransactionScanValidationType];

/** AssetChangeDirection - Direction of an estimated balance change relative to the signer. */
export const AssetChangeDirection = {
  In: 'in',
  Out: 'out',
} as const;

export type AssetChangeDirection =
  (typeof AssetChangeDirection)[keyof typeof AssetChangeDirection];

/** Security Alerts API chain identifier. */
// TODO: Add the correct chain id when the Security Alerts API is updated.
export const SecurityAlertsChain = {
  Mainnet: 'TBC',
} as const;

export type SecurityAlertsChain =
  (typeof SecurityAlertsChain)[keyof typeof SecurityAlertsChain];

export const SecurityAlertsMetadataStruct = union([
  type({ type: literal('wallet'), url: nonempty(string()) }),
  type({ type: literal('in_app') }),
]);

export type SecurityAlertsMetadata = Infer<typeof SecurityAlertsMetadataStruct>;

/** ScanTransactionRequest */
export const SecurityScanRequestStruct = type({
  accountAddress: string(),
  origin: string(),
  scope: enums(Object.values(KnownCaip2ChainId)),
  transaction: string(),
});

export const ScanTransactionRequestStruct = type({
  account_address: nonempty(string()),
  chain: enums(Object.values(SecurityAlertsChain)),
  metadata: SecurityAlertsMetadataStruct,
  transaction: string(),
  options: optional(array(enums(Object.values(TransactionScanOption)))),
});

export type SecurityScanRequest = Infer<typeof SecurityScanRequestStruct>;

/** XrplTransactionScanResponse */
const XrplAssetTransferDetailsStruct = type({
  raw_value: number(),
  value: number(),
  summary: optional(nullable(string())),
  usd_price: optional(nullable(number())),
});

export const XrplIouAssetDetailsStruct = type({
  type: literal('ASSET'),
  code: string(),
  issuer: string(),
  org_name: string(),
  org_url: string(),
});

export const XrplNativeAssetDetailsStruct = type({
  type: literal('NATIVE'),
  code: literal('XRP'),
});

/** Blockaid labels XRPL MPT assets as `SEP41` in scan responses. */
export const XrplMptAssetDetailsStruct = type({
  type: literal('SEP41'),
  address: string(),
  name: string(),
  symbol: string(),
  decimals: number(),
});

/** Catch-all asset shape so Blockaid responses with unsupported types still parse. */
export const XrplUnknownAssetDetailsStruct = type({
  type: string(),
});

const XrplAssetDetailsStruct = union([
  XrplNativeAssetDetailsStruct,
  XrplIouAssetDetailsStruct,
  XrplMptAssetDetailsStruct,
  XrplUnknownAssetDetailsStruct,
]);

export const XrplAssetDiffStruct = type({
  asset: XrplAssetDetailsStruct,
  asset_type: string(),
  in: optional(nullable(XrplAssetTransferDetailsStruct)),
  out: optional(nullable(XrplAssetTransferDetailsStruct)),
});

const XrplSimulationSuccessStruct = type({
  status: literal('Success'),
  account_summary: type({
    account_assets_diffs: optional(array(XrplAssetDiffStruct)),
    account_exposures: optional(array(unknown())),
    account_ownerships_diff: optional(array(unknown())),
    total_usd_diff: optional(
      type({
        in: number(),
        out: number(),
        total: optional(number()),
      }),
    ),
  }),
  assets_ownership_diff: optional(record(string(), unknown())),
  address_details: optional(array(unknown())),
  assets_diffs: optional(record(string(), array(XrplAssetDiffStruct))),
  exposures: optional(record(string(), array(unknown()))),
});

const XrplSimulationErrorStruct = type({
  status: literal('Error'),
  error: string(),
});

const XrplValidationSuccessStruct = type({
  status: literal('Success'),
  result_type: enums(Object.values(TransactionScanValidationType)),
  classification: optional(string()),
  description: optional(string()),
  reason: optional(string()),
  features: optional(array(unknown())),
});

const XrplValidationErrorStruct = type({
  status: literal('Error'),
  error: string(),
});

export const XrplTransactionScanResponseStruct = type({
  simulation: optional(
    nullable(union([XrplSimulationSuccessStruct, XrplSimulationErrorStruct])),
  ),
  validation: optional(
    nullable(union([XrplValidationSuccessStruct, XrplValidationErrorStruct])),
  ),
});

export type XrplAssetDiff = Infer<typeof XrplAssetDiffStruct>;

export type XrplTransactionScanResponse = Infer<
  typeof XrplTransactionScanResponseStruct
>;

/** TransactionScanResult */
const TransactionScanAssetChangeStruct = type({
  type: enums(Object.values(AssetChangeDirection)),
  value: nullable(string()),
  price: nullable(number()),
  symbol: string(),
  name: string(),
  logo: nullable(string()),
});

const TransactionScanValidationStruct = type({
  type: nullable(enums(Object.values(TransactionScanValidationType))),
  reason: nullable(string()),
  description: nullable(string()),
});

const TransactionScanErrorStruct = type({
  type: nullable(
    enums(Object.values(['simulation', 'validation', 'response'])),
  ),
  code: nullable(string()),
  message: nullable(string()),
});

export const TransactionScanResultStruct = type({
  status: enums(['SUCCESS', 'ERROR']),
  estimatedChanges: type({
    assets: array(TransactionScanAssetChangeStruct),
  }),
  validation: nullable(TransactionScanValidationStruct),
  error: nullable(TransactionScanErrorStruct),
});

export type TransactionScanAssetChange = Infer<
  typeof TransactionScanAssetChangeStruct
>;

export type TransactionScanResult = Infer<typeof TransactionScanResultStruct>;

export type TransactionScanEstimatedChanges =
  TransactionScanResult['estimatedChanges'];

export type TransactionScanStatus = TransactionScanResult['status'];

export type TransactionScanError = Infer<typeof TransactionScanErrorStruct>;

export type TransactionScanValidation = Infer<
  typeof TransactionScanValidationStruct
>;
