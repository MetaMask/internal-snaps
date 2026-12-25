# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `withFailurePhase` and the `FailurePhase` phases (`validation`, `confirmation`, `snap_rpc`, `broadcast`, `unknown`), which tag an error with the phase of a dApp transaction in which it occurred, and optionally an `errorCode`, in the error's `data` ([#792](https://github.com/MetaMask/internal-snaps/pull/792), [#801](https://github.com/MetaMask/internal-snaps/pull/801))
- Add shared collection helpers (`entries`, `keys`, `values`, `pushToRecordArray`, `pushToMapSet`) ([#717](https://github.com/MetaMask/internal-snaps/pull/717))
- Add shared Snap RPC helpers (`getSnapProvider`, `getBip32Entropy`, `listEntropySources`, `getDefaultEntropySource`, `getClientStatus`, `scheduleBackgroundEvent`, `cancelBackgroundEvent`, `cancelBackgroundEventIfExists`, `createInterface`, `updateInterfaceIfExists`, `updateInterfaceWithContext`, `getInterfaceContextIfExists`, `showDialog`, `resolveInterface`, `getPreferences`) and the `Duration` constants ([#681](https://github.com/MetaMask/internal-snaps/pull/681))
- Add `i18n(locale)` for translating messages in any of the available locales, replacing `{placeholder}` values and falling back to English for messages a locale lacks and for locales without a catalog; add `localeCatalogs` with every locale's messages, and the `Locale` and `LocalizedMessage` types and the `FALLBACK_LANGUAGE` constant ([#575](https://github.com/MetaMask/internal-snaps/pull/575))

### Changed

- **BREAKING:** the "Transaction Finalized" event now reports the terminal status as `status` instead of `transaction_status` ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
  - `unconfirmed` is reported as `submitted`, since the shared events have no value for an unsettled status
- **BREAKING:** Remove the `trackError` option of `createFetchPolicy`, so a call that uses up its retries is no longer reported to Sentry ([#770](https://github.com/MetaMask/internal-snaps/pull/770))
  - The "Snap Service Degraded" event already tracks these calls. Remove `trackError` from your `createFetchPolicy` options.
  - With `analytics`, `isReportedFetchPolicyError` returns `true` for every call that used up its retries, so callers skip reporting it.
- **BREAKING:** `getTransactionSecurityProperties` no longer reports a scan's error message as `securityAlertDescription`, and `SecurityScanOutcome` no longer has an `error` field ([#673](https://github.com/MetaMask/internal-snaps/pull/673))
- A plain transfer is reported as `transaction_type: 'simpleSend'` instead of `send`, which is the value the shared transaction events declare and the one the EVM clients send ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
- Report `source` and `referrer` on transaction and security events, following the EVM clients: `source` is `user` when MetaMask or a background job started the transaction and `dapp` when a dapp requested it, and `referrer` carries the origin ([#773](https://github.com/MetaMask/internal-snaps/pull/773))

### Fixed

- Skip user rejections from `snap_trackError` reporting even when they are tagged with `withFailurePhase`, which wraps them in a generic `SnapError` ([#812](https://github.com/MetaMask/internal-snaps/pull/812))
  - The default filter of `createTrackError` now also skips any error whose JSON-RPC error code is `4001`, not just `UserRejectedRequestError` instances

## [3.4.0]

### Added

- Add the `PaymentReferenceScreen` UI component for network-agnostic memo / destination-tag input flows ([#666](https://github.com/MetaMask/internal-snaps/pull/666))
- Extend the "Transaction Added", "Transaction Rejected", "Transaction Approved", "Transaction Submitted", and "Transaction Finalized" lifecycle events with security fields ([#650](https://github.com/MetaMask/internal-snaps/pull/650), [#659](https://github.com/MetaMask/internal-snaps/pull/659)
  - Add `getTransactionSecurityProperties`, which builds the security fields of a transaction event from a scan's `validation`. A simulation error is never reported as the security error.
- Add `getScanOptions`, which returns the Security Alerts scan options (`simulation` and/or `validation`) that the user's preferences enable ([#660](https://github.com/MetaMask/internal-snaps/pull/660))

### Changed

- `createFetchPolicy` now logs terminal failures at the error level instead of the warning level, and its `logger` option is typed as `Pick<Logger, 'warn' | 'error'>` ([#652](https://github.com/MetaMask/internal-snaps/pull/652))
  - Retries exhausted, the circuit opening, and failures to report either are now error logs
  - `AnalyticsService.trackEvent` likewise logs failed tracks at the error level

### Deprecated

- Deprecate `AnalyticsService.trackSecurityAlertDetected` and `AnalyticsService.trackSecurityScanCompleted`, which send the "Security Alert Detected" and "Security Scan Completed" events ([#650](https://github.com/MetaMask/internal-snaps/pull/650))

## [3.3.0]

### Added

- Add optional `analytics` and `trackError` options to `createFetchPolicy`, to send the "Snap Service Degraded" and "Snap Service Unavailable" events and report calls that use up their retries ([#566](https://github.com/MetaMask/internal-snaps/pull/566))
- Add `isReportedFetchPolicyError`, so callers can skip errors a policy already reported ([#566](https://github.com/MetaMask/internal-snaps/pull/566))
- Add `trackServiceDegraded` and `trackServiceUnavailable` to `AnalyticsService` ([#566](https://github.com/MetaMask/internal-snaps/pull/566))
- Add `getUnreportedSyncFailures`, which works like `getSyncFailuresFromSettledResult` but skips rejections a fetch policy already reported ([#607](https://github.com/MetaMask/internal-snaps/pull/607))

### Changed

- Change the default `shouldTrack` of `createTrackError` and `createSnapErrorHandling` to also skip errors a fetch policy already reported (`isReportedFetchPolicyError`) ([#642](https://github.com/MetaMask/internal-snaps/pull/642))
- Change `requiresMaliciousAcknowledgement` to accept the security-alerts preference and verdict, treating a missing preference as disabled, and allow `TransactionAlert` callers to select the unavailable-scan banner severity ([#578](https://github.com/MetaMask/internal-snaps/pull/578))

### Fixed

- `SecurityAlertsApiClient.scanTransaction` now keeps the fetch policy's network error as the `cause` of the `HttpError` it throws, so `isReportedFetchPolicyError` recognises network failures the policy already reported ([#583](https://github.com/MetaMask/internal-snaps/pull/583))

## [3.2.0]

### Added

- Add the `MaliciousAcknowledgementScreen` and `ConfirmationFooter` UI components and the `MaliciousAcknowledgementFormNames` form element names, add the `requiresMaliciousAcknowledgement` helper ([#501](https://github.com/MetaMask/internal-snaps/pull/501))

## [3.1.0]

### Added

- Add `executeWithFetchPolicy` for wrapping transport-only operations in a policy created by `createFetchPolicy`, passing `SyntaxError` and abort errors through unchanged, passing errors already in the policy shape through unchanged, and mapping any other error with an optional mapper (defaulting to a network failure) ([#478](https://github.com/MetaMask/internal-snaps/pull/478))
- Add `fetchWithPolicy` for the common policy-wrapped HTTP call: a fetch with a 10 second timeout, a status check that throws a `FetchPolicyError` for non-2xx responses (honouring `Retry-After`), and a body read inside the policy ([#478](https://github.com/MetaMask/internal-snaps/pull/478))
- Add `parseRetryAfter` for parsing a `Retry-After` header value as milliseconds ([#478](https://github.com/MetaMask/internal-snaps/pull/478))
- Add the `FetchPolicy` type, the minimal policy surface `executeWithFetchPolicy` and `fetchWithPolicy` accept ([#478](https://github.com/MetaMask/internal-snaps/pull/478))
- Add the shared `BaseTransactionScanService` base class for network snap transaction scan services, owning the shared scan dependencies (Security Alerts API client, analytics, logger, error reporting) and the scan analytics orchestration ([#397](https://github.com/MetaMask/internal-snaps/pull/397))
  - Add the shared Security Alerts API HTTP client for `BaseTransactionScanService`.
- Add an optional `policy` to the shared Security Alerts API client options, retrying transient scan failures (network errors, timeouts, HTTP 408, 425, 429, 500, 502, 503 and 504) with backoff and circuit breaking when given ([#492](https://github.com/MetaMask/internal-snaps/pull/492))

## [3.0.0]

### Added

- Add `createFetchPolicy`, a retry and circuit-breaker policy for calls to one upstream service, built on `createServicePolicy` from `@metamask/base-data-service` ([#462](https://github.com/MetaMask/internal-snaps/pull/462))
  - Retries only transient errors (network failures, timeouts and HTTP 408, 425, 429, 500, 502, 503 and 504), up to 3 times, with exponential backoff and jitter
  - Waits for the error's `retryAfterMs` when it is longer than the backoff, and doesn't retry when it is over `MAX_RETRY_AFTER_MS` (30 seconds)
  - Opens the circuit for 30 seconds on repeated transient errors or 5xx responses, but not on other 4xx, aborts or validation errors
  - Logs retries, give-ups, `Retry-After` values over the cap and circuit breaks to the given `logger`
- Add the `FetchPolicyError` type, `createFetchPolicyError`, `FetchPolicyErrorName` and `isTransientError` for converting errors to the shape `createFetchPolicy` decides on ([#462](https://github.com/MetaMask/internal-snaps/pull/462))
- Re-export `BrokenCircuitError` from `@metamask/base-data-service`, the error `createFetchPolicy` policies throw while the circuit is open ([#462](https://github.com/MetaMask/internal-snaps/pull/462))
  - Its `name` is `Error`, so check for it with `instanceof`
- Add a `@metamask/snap-networks-utils/performance-shim` export, which snaps must provide as the `performance` global (e.g. with webpack's `ProvidePlugin`) to use `createFetchPolicy` ([#462](https://github.com/MetaMask/internal-snaps/pull/462))

### Removed

- **BREAKING:** Remove the CommonJS build; the package is now published as ESM only ([#452](https://github.com/MetaMask/internal-snaps/pull/452))
  - `require('@metamask/snap-networks-utils')` no longer works. Import the package from ESM code or a bundler such as `mm-snap` (webpack) instead

## [2.0.0]

### Added

- Add a shared `ActionHeader` Snaps JSX component for the centered header at the top of transaction confirmations, rendering a large `title`, an optional muted `subtitle`, and an optional extra-large asset icon (`iconUrl`) ([#431](https://github.com/MetaMask/internal-snaps/pull/431))
- Add `resolveFlowTransactionType` for classifying unified swap and bridge transactions from source and destination ([#434](https://github.com/MetaMask/internal-snaps/pull/434))
- Add the more descriptive `resolveUnifiedSwapTransactionType` alias for unified swap and bridge classification ([#441](https://github.com/MetaMask/internal-snaps/pull/441))
- Support importing `.svg` files as strings in the package source, like in a Snap ([#423](https://github.com/MetaMask/internal-snaps/pull/423))
  - The files are copied to `dist/` as-is, so consumers must bundle the package with `mm-snap` (or another bundler that loads `.svg` files as source)
- Add shared `Asset` and `AssetIcon` Snaps JSX components for displaying an asset inline in transaction confirmations ([#418](https://github.com/MetaMask/internal-snaps/pull/418))
  - `Asset` renders an optional display-ready fiat value (or a loading skeleton), the asset icon, then the amount and symbol, optionally as an explorer link
  - The icon can be an image URL, a Snaps icon (`iconName`), or hidden (`hideIcon`); `AssetIcon` falls back to a question-mark icon when the URL is missing or blank
- Add a shared `TransactionAlert` Snaps JSX component for transaction confirmations, rendering a single scan banner for the in-progress, scan-failed, scan-error, and malicious/warning security validation states ([#408](https://github.com/MetaMask/internal-snaps/pull/408))
  - Takes translated `labels` (`TransactionAlertLabels`), `isFetching` and `isFetchError` flags, a resolved `error` (`TransactionAlertError`), and a `validation` (`TransactionAlertValidation`)
- Populate the optional `transaction_type` property on the `Transaction Added`, `Transaction Approved`, `Transaction Rejected`, and `Transaction Submitted` events tracked by `AnalyticsService`. ([#393](https://github.com/MetaMask/internal-snaps/pull/393))
- Add a shared `EstimatedChanges` Snaps JSX component for transaction confirmations, rendering send/receive asset rows with loading, not-available, and no-changes states ([#369](https://github.com/MetaMask/internal-snaps/pull/369))
- Add `SynchronizationError`, `formatAccountSyncFailures`, and the `AccountSyncFailure` type, for reporting account synchronization failures with per-account failure details embedded in the error message (details must live in the message because `snap_trackError` only serializes `name`, `message`, `stack`, and `cause`). ([#374](https://github.com/MetaMask/internal-snaps/pull/374))
- Add `wrapSnapHandlers` to wrap any Snap entrypoint handlers with `withCatchAndThrowSnapError`, with optional per-handler `logError` overrides ([#341](https://github.com/MetaMask/internal-snaps/pull/341))
- Add `noopAssetHandlers`, the no-op asset entrypoints network Snaps must export to keep the `endowment:assets` permission ([#341](https://github.com/MetaMask/internal-snaps/pull/341))
- Add a shared `AnalyticsService` and typed event properties for network Snap telemetry. ([#327](https://github.com/MetaMask/internal-snaps/pull/327))
- Add shared configuration utilities for network snaps ([#309](https://github.com/MetaMask/internal-snaps/pull/309))
  - `BaseConfigProvider`, a base class owning the configuration lifecycle (parse the explicitly passed environment once against a Superstruct, frozen config, fail-fast on invalid environments)
  - `parseEnv` for fail-fast parsing of raw environment records against a struct
  - `emptyToUndefined`, `commaSeparatedListOf`, `parseIntegerStruct`, and `parseFloatStruct` structs for parsing environment variables
  - `LogLevelStruct` for parsing a `LogLevel` from an environment variable
- Add `defaultedUrlStruct` for validating URL environment variables that fall back to a default when unset or empty. ([#312](https://github.com/MetaMask/internal-snaps/pull/312))
- Add `ExtendedKeyringAccount`, `KeyringAccountExtension`, and `asStrictKeyringAccount` for snap keyring accounts that persist `entropySource`, `derivationPath`, and `index`. ([#300](https://github.com/MetaMask/internal-snaps/pull/300))
- Add shared snap state helpers `IStateManager`, `State`, and `InMemoryState` (Tron-style write mutex plus blob/path locking). ([#288](https://github.com/MetaMask/internal-snaps/pull/288))
- Add shared caching utilities for network snaps ([#287](https://github.com/MetaMask/internal-snaps/pull/287))
  - `ICache`, `CacheEntry`, and `TimestampMilliseconds` for describing a generic cache
  - `InMemoryCache`, a TTL-backed in-memory cache
  - `StateCache`, a cache backed by a snap state manager
  - `useCache` and `useCacheUntil` for wrapping functions with fixed-TTL and dynamic-expiry caching
- Add shared proof-of-ownership message parsing utilities, batch request/response structs, and batch request/response types. ([#268](https://github.com/MetaMask/internal-snaps/pull/268))
- Add a `UuidStruct` Superstruct for validating UUID v4 strings. ([#243](https://github.com/MetaMask/internal-snaps/pull/243))
- Add helpers `serialize`, `deserialize`, and `Serializable` for round-tripping `BigNumber`, `bigint`, `Uint8Array`, and `undefined` through snap state ([#197](https://github.com/MetaMask/internal-snaps/pull/197))
- Add shared snap error utilities to the main package entry point ([#241](https://github.com/MetaMask/internal-snaps/pull/241))
  - `createWithCatchAndThrowSnapError` for handler-boundary error catching, logging, and Snap RPC normalization
  - `normalizeError` for converting caught values into Snap RPC errors, with optional custom normalizers via `createWithCatchAndThrowSnapError`'s `normalizeErrorFn` option
  - `isSnapRpcError` type guard and `SnapRpcError` union type
- Add shared Sentry error tracking utilities for network snaps ([#246](https://github.com/MetaMask/internal-snaps/pull/246))
  - `createTrackError` for reporting errors to MetaMask via `snap_trackError`
  - `createSnapErrorHandling` to wire `createTrackError` and `createWithCatchAndThrowSnapError`
- Add `InFlightCoalescer`, exported from a new `./dedupe` entry point, which coalesces concurrent async operations by key so callers share one in-flight run ([#149](https://github.com/MetaMask/internal-snaps/pull/149))
- Add shared async batching utilities. ([#211](https://github.com/MetaMask/internal-snaps/pull/211))
- Add origin permission helpers ([#193](https://github.com/MetaMask/internal-snaps/pull/193))
  - `createOriginPermissions` for building origin-to-method maps
  - `validateOrigin` for checking an origin against a permission map
- Add a `buildUrl` utility for safely constructing URLs from paths and parameters. ([#195](https://github.com/MetaMask/internal-snaps/pull/195))
- Add `sanitizeControlCharacters` and `sanitizeUri` utilities for validating and sanitizing user-provided strings and URIs. ([#191](https://github.com/MetaMask/internal-snaps/pull/191))
- Add a `safeMerge` utility for shallowly merging objects. ([#166](https://github.com/MetaMask/internal-snaps/pull/166))
- Add a `UrlStruct` utility for validating safe HTTP, HTTPS, and WebSocket URLs. ([#174](https://github.com/MetaMask/internal-snaps/pull/174))
- Add `getAssetMetadata` to `AssetsProvider`, mapping to the `AssetsController:getAssetMetadata` state lookup so Snaps can read controller metadata for a CAIP-19 asset ([#419](https://github.com/MetaMask/internal-snaps/pull/419))
- Add `getAssets` to `AssetsProvider`, mapping to the `AssetsController:getAssets` one-time fetch so Snaps can fetch uncached combined assets (balance, metadata, price, and `fiatValue`) and update controller state, with `forceUpdate` and `bypassServerCache` support for post-transaction freshness

### Changed

- **BREAKING** Replace the logger utilities with a configurable `Logger` class that requires a log level and supports level filtering, per-instance prefixes, and method decorators. ([#136](https://github.com/MetaMask/internal-snaps/pull/136))
- Bump `@metamask/utils` from `^11.9.0` to `^11.11.9` ([#161](https://github.com/MetaMask/internal-snaps/pull/161))
- **BREAKING** Bump `@metamask/snaps-sdk` from `^11.2.0` to `^12.0.1` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))

## [1.0.0]

### Added

- Implement `RemoteFeatureFlagsProvider` (#104](https://github.com/MetaMask/internal-snaps/pull/104), [#102](https://github.com/MetaMask/internal-snaps/pull/102), [#99](https://github.com/MetaMask/internal-snaps/pull/99))
- Implement `AssetsProvider` ([#82](https://github.com/MetaMask/internal-snaps/pull/82))
- Initial package release ([#79](https://github.com/MetaMask/internal-snaps/pull/79))

[Unreleased]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@3.4.0...HEAD
[3.4.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@3.3.0...@metamask/snap-networks-utils@3.4.0
[3.3.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@3.2.0...@metamask/snap-networks-utils@3.3.0
[3.2.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@3.1.0...@metamask/snap-networks-utils@3.2.0
[3.1.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@3.0.0...@metamask/snap-networks-utils@3.1.0
[3.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@2.0.0...@metamask/snap-networks-utils@3.0.0
[2.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/snap-networks-utils@1.0.0...@metamask/snap-networks-utils@2.0.0
[1.0.0]: https://github.com/MetaMask/internal-snaps/releases/tag/@metamask/snap-networks-utils@1.0.0
