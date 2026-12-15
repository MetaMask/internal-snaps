import {
  BaseConfigProvider,
  LogLevelStruct,
  parseIntegerStruct,
  parseFloatStruct,
  UrlStruct,
} from '@metamask/snap-networks-utils';
import type { Infer } from '@metamask/superstruct';
import { boolean, enums, object, string } from '@metamask/superstruct';

/* eslint-disable no-restricted-globals */
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { Environment, KnownCaip2ChainId } from './api';
import { getSupportedScopes } from './utils/scopes';

const DEFAULT_TOKEN_API_BASE_URL = 'https://tokens.api.cx.metamask.io';

const DEFAULT_STATIC_API_BASE_URL = 'https://static.cx.metamask.io';

const DEFAULT_PRICE_API_BASE_URL = 'https://price.api.cx.metamask.io';

const DEFAULT_SECURITY_ALERTS_API_BASE_URL =
  'https://security-alerts.api.cx.metamask.io';

// BLANK: fictional placeholder until the backend relay exists.
const DEFAULT_RELAY_URL = 'https://relay.placeholder.invalid/api/relay';

const DEFAULT_EXPLORER_MAINNET_BASE_URL =
  'https://stellar.expert/explorer/public';

const DEFAULT_EXPLORER_TESTNET_BASE_URL =
  'https://stellar.expert/explorer/testnet';

const networkConfigStruct = object({
  rpcUrl: UrlStruct,
  horizonUrl: UrlStruct,
  explorerBaseUrl: UrlStruct,
  timeout: parseIntegerStruct(100, 10_000),
});

/**
 * The network config type.
 */
export type NetworkConfig = Infer<typeof networkConfigStruct>;

/**
 * A struct for validating the config.
 */
export const ConfigStruct = object({
  environment: enums(Object.values(Environment)),
  logLevel: LogLevelStruct,
  networks: object({
    [KnownCaip2ChainId.Mainnet]: networkConfigStruct,
    [KnownCaip2ChainId.Testnet]: networkConfigStruct,
  }),
  selectedNetwork: enums(getSupportedScopes()),
  transaction: object({
    timeout: parseIntegerStruct(100, 180),
    pollingAttempts: parseIntegerStruct(0, 10),
    /**
     * Maximum background reschedules for the track-transaction cron job while Horizon has not
     * indexed the transaction (404). Each reschedule is a separate cron run via
     * `scheduleBackgroundEvent`, not an in-process retry loop.
     */
    trackTransactionMaxReschedules: parseIntegerStruct(0, 10),
    /**
     * Multiplier applied to the Stellar network base fee to set the per-operation inclusion fee on
     * submitted transactions. Inclusion fee determines ledger ordering; it is separate from
     * the Soroban resource fee returned by simulation.
     *
     * @see https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering
     */
    baseFeeMultiplier: parseFloatStruct(1, 10),
    /**
     * The maximum fee threshold in XLM for the Stellar network.
     */
    maxFeeThresholdInXLM: parseFloatStruct(1, 1),
    /**
     * The maximum number of Horizon not-found reconcile attempts for a pending transaction.
     * Used with `maxPendingTransactionAge` to evict stale pending txs from snap state;
     * both limits must be exceeded before a pending tx is dropped.
     * Minimum value is 2 to avoid dropping the pending transaction too early.
     */
    maxReconcileAttempts: parseIntegerStruct(2, 5),
    /**
     * The maximum age of a pending transaction in milliseconds.
     * Used with `maxReconcileAttempts` to evict stale pending txs from snap state;
     * both limits must be exceeded before a pending tx is dropped.
     * Minimum value is 15000 to avoid dropping the pending transaction too early.
     */
    maxPendingTransactionAge: parseIntegerStruct(15000, 30000),
  }),
  /**
   * DEV-ONLY sponsorship. Two independent switches:
   * - `gasEnabled`: signed envelopes are submitted to the relay (fee-bumped there) instead of RPC.
   * - `trustlinesEnabled`: trustline additions are wrapped in a sponsorship sandwich paid by `sponsorAccountId`.
   * DRAFT: the relay URL and sponsor account are placeholders (see `snap.config.ts`).
   */
  sponsorship: object({
    gasEnabled: boolean(),
    trustlinesEnabled: boolean(),
    relayUrl: UrlStruct,
    sponsorAccountId: string(),
  }),
  api: object({
    tokenApi: object({
      baseUrl: UrlStruct,
    }),
    staticApi: object({
      baseUrl: UrlStruct,
    }),
    priceApi: object({
      baseUrl: UrlStruct,
    }),
    securityAlertsApi: object({
      baseUrl: UrlStruct,
    }),
  }),
  cache: object({
    ttlMilliseconds: object({
      // 1 hour
      spotPrices: parseIntegerStruct(1000, 60 * 60 * 1000 * 1),
      // 1 hour
      baseFee: parseIntegerStruct(1000, 60 * 60 * 1000 * 1),
      // 10 minutes (Horizon account payload; aligns with on-chain account cache usage)
      loadOnChainAccount: parseIntegerStruct(1000, 10 * 60 * 1000 * 1),
      // Short: simulation is sequence- and footprint-sensitive
      simulateTransaction: parseIntegerStruct(1000, 10 * 1000),
      // SEP-41 balance reads (multicall on mainnet)
      sep41AssetBalance: parseIntegerStruct(1000, 30 * 1000),
      // Keyring getAccountAssets result reused by the following getAccountBalances call
      fetchOnChainAccount: parseIntegerStruct(1000, 5 * 1000),
      // 1 hour — token API asset catalog. Account sync hot-reloads when older.
      assetMetadata: parseIntegerStruct(1000, 60 * 60 * 1000),
    }),
  }),
});

/**
 * The config type.
 */
export type Config = Infer<typeof ConfigStruct>;

/**
 * The environment consumed by the snap. Each `process.env` reference is
 * replaced with its build-time value (see `snap.config.ts`).
 */
const ENVIRONMENT = {
  environment: process.env.ENVIRONMENT,
  logLevel: process.env.LOG_LEVEL,
  networks: {
    [KnownCaip2ChainId.Mainnet]: {
      rpcUrl: process.env.STELLAR_RPC_URL_MAINNET,
      horizonUrl: process.env.STELLAR_HORIZON_URL_MAINNET,
      explorerBaseUrl:
        process.env.STELLAR_EXPLORER_MAINNET_BASE_URL ||
        DEFAULT_EXPLORER_MAINNET_BASE_URL,
    },
    [KnownCaip2ChainId.Testnet]: {
      rpcUrl: process.env.STELLAR_RPC_URL_TESTNET,
      horizonUrl: process.env.STELLAR_HORIZON_URL_TESTNET,
      explorerBaseUrl:
        process.env.STELLAR_EXPLORER_TESTNET_BASE_URL ||
        DEFAULT_EXPLORER_TESTNET_BASE_URL,
    },
  },
  selectedNetwork: KnownCaip2ChainId.Mainnet,
  sponsorship: {
    // Dev-only toggles, set at build time.
    gasEnabled: process.env.STELLAR_ENABLE_GAS_SPONSORSHIP === 'true',
    trustlinesEnabled:
      process.env.STELLAR_ENABLE_TRUSTLINES_SPONSORSHIP === 'true',
    // BLANK: real relay host. Placeholder path per the spec.
    relayUrl: process.env.STELLAR_RELAY_URL || DEFAULT_RELAY_URL,
    // BLANK: public key of the relay's sponsor account (funds reserves).
    sponsorAccountId: process.env.STELLAR_SPONSOR_ACCOUNT_ID ?? '',
  },
  transaction: {
    timeout: process.env.STELLAR_TRANSACTION_TIMEOUT,
    pollingAttempts: process.env.STELLAR_TRANSACTION_POLLING_ATTEMPTS,
    trackTransactionMaxReschedules:
      process.env.STELLAR_TRACK_TRANSACTION_MAX_RESCHEDULES,
    baseFeeMultiplier: process.env.STELLAR_BASE_FEE_MULTIPLIER,
    maxFeeThresholdInXLM: process.env.STELLAR_MAX_FEE_THRESHOLD_IN_XLM,
    maxReconcileAttempts: process.env.STELLAR_MAX_RECONCILE_ATTEMPTS,
    maxPendingTransactionAge: process.env.STELLAR_MAX_PENDING_TRANSACTION_AGE,
  },
  api: {
    tokenApi: {
      baseUrl: process.env.TOKEN_API_BASE_URL || DEFAULT_TOKEN_API_BASE_URL,
    },
    staticApi: {
      baseUrl: process.env.STATIC_API_BASE_URL || DEFAULT_STATIC_API_BASE_URL,
    },
    priceApi: {
      baseUrl: process.env.PRICE_API_BASE_URL || DEFAULT_PRICE_API_BASE_URL,
    },
    securityAlertsApi: {
      baseUrl:
        process.env.SECURITY_ALERTS_API_BASE_URL ||
        DEFAULT_SECURITY_ALERTS_API_BASE_URL,
    },
  },
  cache: {
    ttlMilliseconds: {
      spotPrices: process.env.STELLAR_SPOT_PRICES_TTL_MILLISECONDS,
      baseFee: process.env.STELLAR_BASE_FEE_TTL_MILLISECONDS,
      loadOnChainAccount:
        process.env.STELLAR_LOAD_ON_CHAIN_ACCOUNT_TTL_MILLISECONDS,
      simulateTransaction:
        process.env.STELLAR_SIMULATE_TRANSACTION_TTL_MILLISECONDS,
      sep41AssetBalance:
        process.env.STELLAR_SEP41_ASSET_BALANCE_TTL_MILLISECONDS,
      fetchOnChainAccount:
        process.env.STELLAR_KEYRING_LIVE_ACCOUNT_TTL_MILLISECONDS,
      assetMetadata: process.env.STELLAR_ASSET_METADATA_TTL_MILLISECONDS,
    },
  },
};

/**
 * The configuration provider of the snap.
 * The environment is parsed and the config built exactly once, when this
 * module is imported.
 *
 * @example
 * const { selectedNetwork } = configProvider.config;
 */
export const configProvider = new BaseConfigProvider(ENVIRONMENT, ConfigStruct);

/**
 * The app config.
 * Built once from env vars injected at build time (see snap.config.ts).
 * Validation throws if the config is invalid; ensure required env vars are
 * set when building the Snap.
 */
export const AppConfig = configProvider.config;

/* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
