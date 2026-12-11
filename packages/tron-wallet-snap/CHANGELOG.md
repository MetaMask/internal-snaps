# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [4.6.1]

### Uncategorized

- revert(tron): revert my Tron commits and the test coverage series ([#774](https://github.com/MetaMask/internal-snaps/pull/774))
- chore(tron): hold tronweb protobuf output as unknown in expiration refresher ([#694](https://github.com/MetaMask/internal-snaps/pull/694))
- chore(tron): hold tronweb protobuf output as unknown in send service ([#693](https://github.com/MetaMask/internal-snaps/pull/693))
- test(tron): read typed mock calls in confirm transaction request render test ([#704](https://github.com/MetaMask/internal-snaps/pull/704))
- chore(tron): narrow unknown errors in `sanitizeSensitiveError` ([#690](https://github.com/MetaMask/internal-snaps/pull/690))
- feat: remove sentry errors from the fetchPolicy reporting ([#770](https://github.com/MetaMask/internal-snaps/pull/770))
- test(tron): expand cronjob and confirmation view unit test coverage [4/4] ([#769](https://github.com/MetaMask/internal-snaps/pull/769))
- test(tron): expand handler unit test coverage [3/4] ([#768](https://github.com/MetaMask/internal-snaps/pull/768))
- test(tron): expand service unit test coverage [2/4] ([#766](https://github.com/MetaMask/internal-snaps/pull/766))
- test(tron): expand client and utility test coverage [1/4] ([#765](https://github.com/MetaMask/internal-snaps/pull/765))
- chore(tron): look up known asset icons without the in operator ([#691](https://github.com/MetaMask/internal-snaps/pull/691))
- chore(tron): type the derived keypair batch results array ([#688](https://github.com/MetaMask/internal-snaps/pull/688))
- refactor(tron): use `AssetsController` `Asset` directly ([#764](https://github.com/MetaMask/internal-snaps/pull/764))
- refactor(tron)!: remove deprecated assets code ([#737](https://github.com/MetaMask/internal-snaps/pull/737))
- chore(deps): bump `@metamask/snaps-sdk` from `^12.0.1` to `^13.1.0` ([#730](https://github.com/MetaMask/internal-snaps/pull/730))
- Release/26.0.0 ([#724](https://github.com/MetaMask/internal-snaps/pull/724))
- test(tron): type send service test mocks ([#699](https://github.com/MetaMask/internal-snaps/pull/699))
- chore(tron): type proof-of-ownership results and tronweb protobuf output ([#692](https://github.com/MetaMask/internal-snaps/pull/692))
- chore(tron): type settled rejection reasons as `unknown` in snap assets adapter ([#689](https://github.com/MetaMask/internal-snaps/pull/689))
- chore(tron): parse Price API responses as `unknown` before asserting ([#686](https://github.com/MetaMask/internal-snaps/pull/686))
- chore(tron): parse Token API responses as `unknown` before asserting ([#687](https://github.com/MetaMask/internal-snaps/pull/687))

### Fixed

- Quote a Send to an unknown destination against a hardcoded inactive account instead of the Tron zero address, since this breaks some tokens' simulations ([#776](https://github.com/MetaMask/internal-snaps/pull/776))
- `getMaxSendableAmount` now returns the whole balance of an asset when there are insufficient funds to cover fees, instead of `0` ([#776](https://github.com/MetaMask/internal-snaps/pull/776))

## [4.6.0]

### Added

- Add security telemetry fields to the "Transaction Approved", "Transaction Rejected", "Transaction Submitted", and "Transaction Finalized" events for the send flow ([#660](https://github.com/MetaMask/internal-snaps/pull/660), [#673](https://github.com/MetaMask/internal-snaps/pull/673))
- Add security telemetry fields to the "Transaction Approved" and "Transaction Rejected" events for dApp transaction signing ([#662](https://github.com/MetaMask/internal-snaps/pull/662))

### Fixed

- Return `computeStakeFee` validation errors as `{ code }` objects instead of bare strings, matching the other client request handlers ([#672](https://github.com/MetaMask/internal-snaps/pull/672))
- Derive Tron staking positions and account resources from the TRX asset's balance metadata when the assets migration is active, instead of relying on legacy special asset entries from the controller ([#658](https://github.com/MetaMask/internal-snaps/pull/658))

## [4.5.0]

### Added

- Add the `getMaxSendableAmount` client request method, returning the maximum amount that can be sent for TRX and TRC-20 assets. The maximum leaves enough TRX for the network fees and account activation (native sends) or the transfer fee (TRC-20), and the destination is conservatively assumed unactivated when omitted ([#555](https://github.com/MetaMask/internal-snaps/pull/555))
- Require risk acknowledgement before confirming transactions flagged as malicious. ([#578](https://github.com/MetaMask/internal-snaps/pull/578))

### Changed

- Report Trongrid, Tron HTTP, TronWeb provider and broadcast, Price API, Token API and Security Alerts API outages through the shared fetch policy ([#607](https://github.com/MetaMask/internal-snaps/pull/607))
  - Slow or failing requests now emit `Snap Service Degraded` and `Snap Service Unavailable` Segment events, and give-ups are sent to Sentry without URLs, request params or response data.
  - Errors the policy already reported, including open-circuit rejections during account synchronization, are no longer sent to Sentry a second time.
- Show security alerts separately from transaction and simulation errors, prioritizing blocking errors ([#603](https://github.com/MetaMask/internal-snaps/pull/603))
- Show a consistent informational security-check unavailable banner when validation fails or a scan returns no requested results, including validation. ([#601](https://github.com/MetaMask/internal-snaps/pull/601))
- `onAmountInput` now estimates send fees when `toAddress` is not provided ([#554](https://github.com/MetaMask/internal-snaps/pull/554))
  - Previously, `onAmountInput` returned true for all cases when `toAddress` was not provided
  - Native TRX and TRC-10 transfers now add a pessimistic account activation fee on top of the estimated transfer fee; TRC-20 transfers only estimate the transfer fee
  - Fee estimation now fails instead of treating an account whose on-chain lookup failed as inactive

## [4.4.1]

### Fixed

- Exclude testnet scopes from `AssetsService.fetchAccountAssetsByIDs` and `SnapAssetsAdapter.fetchAssetsAndBalancesForAccount` when fetching balances ([#576](https://github.com/MetaMask/internal-snaps/pull/576))
  - Testnet calls were causing failures that prevented balance updates, causing stale balances to be displayed.

## [4.4.0]

### Added

- Support `VoteWitnessContract` and `AccountPermissionUpdateContract` transactions by upgrading TronWeb to 6.5.1. ([#561](https://github.com/MetaMask/internal-snaps/pull/561))

### Fixed

- Align transaction security warning copy and scan-loading behavior with user preferences. ([#557](https://github.com/MetaMask/internal-snaps/pull/557))

## [4.3.1]

### Fixed

- Allow transaction confirmation after remote simulation failures while retaining security warnings and checks for locally invalid transactions. ([#552](https://github.com/MetaMask/internal-snaps/pull/552))

## [4.3.0]

### Changed

- Cache identical TronGrid and Tron provider requests for 5 seconds, so rapid keyring calls such as `getAccountAssets` and `getAccountBalances` reuse the previous result instead of repeating the network call. ([#500](https://github.com/MetaMask/internal-snaps/pull/500))
- Use the shared `executeWithFetchPolicy`, `fetchWithPolicy`, and `parseRetryAfter` helpers from `@metamask/snap-networks-utils`, and apply the shared fetch policy to `TokenApiClient` and the Security Alerts API client. ([#492](https://github.com/MetaMask/internal-snaps/pull/492))
- Retry transient TronGrid, Tron provider, price API, and signed transaction broadcast failures with bounded backoff and per-attempt timeouts. Broadcast retries reuse the same signed transaction ID, and duplicate broadcasts are treated as successful. ([#472](https://github.com/MetaMask/internal-snaps/pull/472))
- Extend the shared `BaseTransactionScanService` from `@metamask/snap-networks-utils` in the transaction scan service. Align the Tron security-scan request and response handling with the Blockaid API documentation ([#397](https://github.com/MetaMask/internal-snaps/pull/397))

## [4.2.0]

### Added

- Fetch fresh asset data before send, stake, unstake, and claim flows so validation, fee estimation, and confirmations never act on stale balances. When the assets migration is active, everything (including special assets) is fetched through an `AssetsController` one-time fetch with `forceUpdate` and `bypassServerCache`; otherwise the Snap syncs from Tron RPC and reads local state ([#390](https://github.com/MetaMask/internal-snaps/pull/390))

### Fixed

- Allow self-sends of TRX ([#454](https://github.com/MetaMask/internal-snaps/pull/454))

## [4.1.0]

### Added

- Emit `transaction_type` and `transaction_status` on the transaction lifecycle events, with `transaction_type` derived from the contract type (so a flow can be attributed by combining `origin` and `transaction_type`) and `transaction_status` reporting the on-chain outcome on `Transaction Finalized`. ([#399](https://github.com/MetaMask/internal-snaps/pull/399), [#405](https://github.com/MetaMask/internal-snaps/pull/405))

### Changed

- Classify `transaction_type` for the unified swap/bridge flow with the new optional `sourceAssetId`/`destAssetId` request options. Classify TRC20 smart-contract calls by function selector (so a `transfer` reports `send` and an `approve` reports `tokenApprove` instead of `unknown`) ([#434](https://github.com/MetaMask/internal-snaps/pull/434))
- Change the last behaviours missing for the `AssetsController` migration to happen ([#424](https://github.com/MetaMask/internal-snaps/pull/424))
  - When the assets migration feature flag is active, the snap no longer fetches, persists, or publishes assets: the periodic sync cronjob and the synchronization triggered by selected account changes no longer touch assets or emit `AccountAssetListUpdated` and `AccountBalancesUpdated` events, leaving asset syncing to the `AssetsController`
  - When the live assets and balances are fetched by `getAccountAssets` and `getAccountBalances`, they are persisted to local state without emitting `AccountAssetListUpdated` and `AccountBalancesUpdated` events
- Validate network and CAIP asset type values coming from untrusted boundaries (RPC request params, the Keyring API, the AssetsController) instead of force-casting them, so unsupported values fail fast with an `Invalid params` error ([#403](https://github.com/MetaMask/internal-snaps/pull/403))
- Render the confirmation "Estimated changes" section with the shared `EstimatedChanges` component from `@metamask/snap-networks-utils` ([#396](https://github.com/MetaMask/internal-snaps/pull/396))
  - Estimated changes from the previous scan now stay visible while a confirmation re-scans, instead of showing a loading skeleton
- Render the confirmation security alert banner with the shared `TransactionAlert` component from `@metamask/snap-networks-utils` ([#414](https://github.com/MetaMask/internal-snaps/pull/414))
  - A "Checking for security issues" banner is now shown while the transaction scan is in progress, instead of a loading skeleton
- Render the confirmation fee asset rows with the shared `Asset` component from `@metamask/snap-networks-utils` ([#429](https://github.com/MetaMask/internal-snaps/pull/429))
- Render the confirmation title with the shared `ActionHeader` component from `@metamask/snap-networks-utils` ([#438](https://github.com/MetaMask/internal-snaps/pull/438))
- `listAccountAssets` and `getAccountBalances` now fetch live assets and balances from the chain through the Snap's TronGrid clients instead of returning persisted state. ([#388](https://github.com/MetaMask/internal-snaps/pull/388))

### Fixed

- Show "Estimated changes are not available" instead of "No estimated changes" when the transaction scan returns an error result, such as for a malformed transaction ([#396](https://github.com/MetaMask/internal-snaps/pull/396))
- Report the MetaMask origin as lowercase `metamask` instead of `MetaMask` for MetaMask-initiated operations, so the origin matches the value used by the other non-EVM snaps and granted to the keyring methods, and so transaction scan requests are attributed to `https://metamask.io`. The confirmation UI keeps displaying `MetaMask`. ([#392](https://github.com/MetaMask/internal-snaps/pull/392))

## [4.0.0]

### Added

- Add `signProofOfOwnershipBatch` for signing multiple proof-of-ownership messages in one request. ([#265](https://github.com/MetaMask/internal-snaps/pull/265))
- Emit `Transaction Added`, `Transaction Approved`, and `Transaction Rejected` for `signTransaction` confirmations ([#333](https://github.com/MetaMask/internal-snaps/pull/333))
  - Only dApp-initiated transaction confirmations were affected; the unified send flow already emitted these events.
- Report account synchronization failures to Sentry with the failing account IDs and their failure reasons ([#374](https://github.com/MetaMask/internal-snaps/pull/374))

### Changed

- **BREAKING** Bump `@metamask/keyring-api` from `^23.7.0` to `^24.1.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/keyring-snap-sdk` from `^9.2.1` to `^10.0.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/snaps-sdk` from `^11.2.0` to `^12.0.1` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))

### Removed

- **BREAKING** Remove the deprecated `asset` cluster of handlers: `onAssetHistoricalPrice`, `onAssetsConversion`, `onAssetsLookup` and `onAssetsMarketData` ([#263](https://github.com/MetaMask/internal-snaps/pull/263))

### Fixed

- Emit `Transaction Submitted` from the Wallet Standard `signAndSendTransaction` path so its transactions no longer reach `Transaction Finalized` without a matching submit event ([#343](https://github.com/MetaMask/internal-snaps/pull/343))
- Tolerate unknown fields in the Token API metadata response so that new fields added by the API no longer fail validation and fall back to default token metadata ([#320](https://github.com/MetaMask/internal-snaps/pull/320))

## [3.2.0]

### Added

- Use Core's `AssetsController` as the source of truth for fungible assets when the Tron assets migration feature flag is enabled ([#145](https://github.com/MetaMask/internal-snaps/pull/145))

### Changed

- Reduce BIP-44 account discovery to a single entropy fetch by reusing the coin-type deriver for the on-chain activity check ([#149](https://github.com/MetaMask/internal-snaps/pull/149))
- Reduce extension RPC round trips in `keyring_createAccounts` from 5 to at most 4 ([#149](https://github.com/MetaMask/internal-snaps/pull/149))
  - `mergeKeyringAccounts` now returns the merge result instead of requiring a post-merge state re-read, and the existing-accounts read runs in parallel with the BIP-32 entropy fetch.
  - `snap_getBip32Entropy` is now called even when all requested indices already exist (this path only occurs on idempotent retries); no new permissions are required.

### Fixed

- Fix account deletion failing against keyring v2 clients by removing the `AccountDeleted` event emission from `keyring_deleteAccount` ([#149](https://github.com/MetaMask/internal-snaps/pull/149))
  - v2 clients reject v1 lifecycle events, which aborted the deletion before the account was removed from state. Deletion is client-initiated in v2, so no event is needed.
- Coalesce concurrent account synchronization runs for the same accounts so stacked triggers (cronjob and background events) share one run instead of duplicating network fetches, state writes, and keyring events ([#149](https://github.com/MetaMask/internal-snaps/pull/149))
- Bump `@metamask/utils` from `^11.9.0` to `^11.11.9` ([#161](https://github.com/MetaMask/internal-snaps/pull/161))
- Estimate native TRX/TRC-10 sends that activate a new account as 1 TRX plus 100 Bandwidth (or 0.1 TRX when staked Bandwidth is insufficient), instead of TransferContract byte size ([#175](https://github.com/MetaMask/internal-snaps/pull/175))
- Fix SUN → USDT swaps routed through Rango and SunSwap displaying a zero SUN amount in transaction activity ([#134](https://github.com/MetaMask/internal-snaps/pull/134))

## [3.1.0]

### Added

- Add Core messenger plumbing (`coreMessenger`, `RemoteFeatureFlagsProvider`, `AssetsProvider`) for upcoming AssetsController migration ([#95](https://github.com/MetaMask/internal-snaps/pull/95))

### Fixed

- Scope `bip44:discover` activity checks and account creation to the networks declared in the snap manifest, preventing unnecessary calls to testnet APIs during discovery ([#135](https://github.com/MetaMask/internal-snaps/pull/135))

## [3.0.0]

### Added

- **BREAKING** Implement Keyring API v2 (`KeyringSnapRpc` interface) ([#56](https://github.com/MetaMask/internal-snaps/pull/56), [#101](https://github.com/MetaMask/internal-snaps/pull/101), [#105](https://github.com/MetaMask/internal-snaps/pull/105))

### Fixed

- Disclose the mandatory 9999 TRX `WitnessCreateContract` account-upgrade burn on confirmation ([#73](https://github.com/MetaMask/internal-snaps/pull/73))

## [2.0.0]

### Changed

- **BREAKING:** Re-licensed split into LICENSE.MIT or LICENSE.APACHE2 files (SPDX expression unchanged) ([#75](https://github.com/MetaMask/internal-snaps/pull/75))
- This package was migrated from [snap-tron-wallet](https://github.com/MetaMask/snap-tron-wallet). See the source repository for the original [changelog](https://github.com/MetaMask/snap-tron-wallet/blob/main/packages/snap/CHANGELOG.md)
- Bump `@metamask/keyring-api` from `^23.2.0` to `^23.7.0` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Bump `@metamask/keyring-snap-sdk` from `^8.0.0` to `^9.2.1` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Bump `@metamask/snaps-cli` from `^8.3.0` to `^8.4.1` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Bump `@metamask/snaps-sdk` from `^11.1.1` to `^11.2.0` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Bump `@metamask/superstruct` from `^3.2.1` to `^3.4.1` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))

[Unreleased]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.6.1...HEAD
[4.6.1]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.6.0...@metamask/tron-wallet-snap@4.6.1
[4.6.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.5.0...@metamask/tron-wallet-snap@4.6.0
[4.5.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.4.1...@metamask/tron-wallet-snap@4.5.0
[4.4.1]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.4.0...@metamask/tron-wallet-snap@4.4.1
[4.4.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.3.1...@metamask/tron-wallet-snap@4.4.0
[4.3.1]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.3.0...@metamask/tron-wallet-snap@4.3.1
[4.3.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.2.0...@metamask/tron-wallet-snap@4.3.0
[4.2.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.1.0...@metamask/tron-wallet-snap@4.2.0
[4.1.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@4.0.0...@metamask/tron-wallet-snap@4.1.0
[4.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@3.2.0...@metamask/tron-wallet-snap@4.0.0
[3.2.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@3.1.0...@metamask/tron-wallet-snap@3.2.0
[3.1.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@3.0.0...@metamask/tron-wallet-snap@3.1.0
[3.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/tron-wallet-snap@2.0.0...@metamask/tron-wallet-snap@3.0.0
[2.0.0]: https://github.com/MetaMask/internal-snaps/releases/tag/@metamask/tron-wallet-snap@2.0.0
