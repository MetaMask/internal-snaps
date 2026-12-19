# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Tag errors from `signTransaction` and `signAndSendTransaction` with the phase of the dApp transaction in which they occurred, as `failurePhase` (`validation`, `confirmation`, `snap_rpc` or `broadcast`) in the error's `data`, so clients can classify `Dapp Transaction Failed` without parsing the message ([#810](https://github.com/MetaMask/internal-snaps/pull/810)).
- Support classic and programmable Token Metadata NFT buybacks on Solana mainnet through `signPackPartnerBuyback` ([#794](https://github.com/MetaMask/internal-snaps/pull/794)).
- Support Metaplex Core NFT buybacks on Solana mainnet through `signPackPartnerBuyback` ([#793](https://github.com/MetaMask/internal-snaps/pull/793)).
- Add the client-only `signPackPartnerBuyback` method to sign Bubblegum V2 compressed NFT buybacks on Solana mainnet and devnet ([#729](https://github.com/MetaMask/internal-snaps/pull/729)).
- Add the client-only `signPackPartnerBuy` method to sign legacy and v0 Pack Partner purchases on Solana mainnet and devnet ([#655](https://github.com/MetaMask/internal-snaps/pull/655)).
- Add security fields to the "Transaction Approved", "Transaction Rejected", "Transaction Submitted", and "Transaction Finalized" events for in-app sends and dApp transactions ([#674](https://github.com/MetaMask/internal-snaps/pull/674))
  - Sign-only requests report only "Transaction Approved" and "Transaction Rejected", since nothing is submitted

### Changed

- Read Solana assets and metadata from the `AssetsController`. The Snap no longer tracks or persists local asset state, checks the assets migration feature flag, or subscribes to balance WebSockets; transaction history sync reads controller assets and the signature WebSocket remains. The keyring asset methods (`getAccountAssets` and `getAccountBalances`) keep fetching live balances from the Solana RPC nodes as the fallback data source, using the Token API for token metadata. ([#736](https://github.com/MetaMask/internal-snaps/pull/736))
- Show sponsored network fees as struck through with an "Included" label, replacing the "You pay" row. ([#664](https://github.com/MetaMask/internal-snaps/pull/664))

### Fixed

- `getMaxSendableAmount` returns the whole balance of the asset being sent when SOL cannot cover the network fee, instead of `0` ([#797](https://github.com/MetaMask/internal-snaps/pull/797))
- Classify confirmed 0 SOL native and 0 SPL token transfers as `send` instead of `unknown`, so the activity list no longer shows them as a contract interaction ([#753](https://github.com/MetaMask/internal-snaps/pull/753))

## [7.5.0]

### Added

- Require risk acknowledgement before confirming Solana transactions flagged as malicious. Confirm opens a danger-styled acknowledgement screen, and proceeding requires checking the risk checkbox. ([#615](https://github.com/MetaMask/internal-snaps/pull/615))

## [7.4.0]

### Added

- Add the `getMaxSendableAmount` client request method, returning the maximum amount that can be sent for SOL and SPL assets. SOL leaves the rent-exempt minimum and the fee. SPL requires SOL to cover the fee, the rent-exempt minimum, and the recipient ATA rent unless `toAddress` shows the recipient ATA already exists, and the result is `0` when no amount can pass. ([#585](https://github.com/MetaMask/internal-snaps/pull/585))
- `onAmountInput` now accepts an optional `toAddress` parameter for the shared client request shape. ([#589](https://github.com/MetaMask/internal-snaps/pull/589))
- `onAmountInput` now uses `toAddress` to decide whether the recipient ATA rent applies, and returns `Invalid` for unsupported recipients or token accounts for another mint. ([#585](https://github.com/MetaMask/internal-snaps/pull/585))
- Show who pays the network fee on transaction confirmations, and whether a sponsored transaction is free for the user ([#595](https://github.com/MetaMask/internal-snaps/pull/595))
  - When another account pays the fee, the confirmation shows the sponsor and a "You pay" row: "Free" only when no instruction charges the user, otherwise the account rent and payments to the sponsor the user covers
  - Shows "Can't confirm" instead of "Free" when it can't rule out other costs, for example when the simulation fails
  - Simulates the transaction to find what other programs charge the user through the System and token programs, so it doesn't need to know each program

### Changed

- Align Solana transaction security alerts with the shared transaction warning contract ([#617](https://github.com/MetaMask/internal-snaps/pull/617))
- Update Solana confirmation copy to match the shared wording ([#614](https://github.com/MetaMask/internal-snaps/pull/614))
- Report Solana RPC, Price API, Token API, NFT API and Security Alerts API outages through the shared fetch policy ([#583](https://github.com/MetaMask/internal-snaps/pull/583))
  - Slow or failing requests now emit `Snap Service Degraded` and `Snap Service Unavailable` Segment events, and give-ups are sent to Sentry without URLs, request params or response data.
  - The Solana RPC error-tracking transport has been removed, and errors the policy already reported are no longer sent to Sentry a second time.
- Prefer the runtime's native Ed25519 implementation for Solana signatures, falling back to the pure JS polyfill only when Web Crypto does not support Ed25519. ([#600](https://github.com/MetaMask/internal-snaps/pull/600))

### Fixed

- Preserve accounts loaded from address lookup tables when decoding transaction instructions, preventing incomplete account lists and parsing errors during transaction history synchronization. ([#568](https://github.com/MetaMask/internal-snaps/pull/568))

## [7.3.0]

### Changed

- Remove the temporary fallback that injected `https://metamask.io` as the request origin when `keyring_submitRequest` was called without one. ([#533](https://github.com/MetaMask/internal-snaps/pull/533))

## [7.2.0]

### Added

- Route asset reads (`getAccountAssetByID`, `getAccountAssetsByIDs`, `getAccountAssetsByScope`, `getAccountAssets`) through the Core AssetsController when the Solana assets migration flag is active, falling back to the Snap adapter while it is off ([#486](https://github.com/MetaMask/internal-snaps/pull/486))

### Changed

- Retry transient Solana RPC and API read failures with the shared fetch policy while sending transaction submissions only once. ([#478](https://github.com/MetaMask/internal-snaps/pull/478))

### Fixed

- Fix a race condition in the WebSocket connection recovery: the resync no longer derives the accounts to sync from the subscription list (which `#reSubscribe` concurrently deletes and re-creates during recovery — a read landing inside that window silently skipped the resync). ([#490](https://github.com/MetaMask/internal-snaps/pull/490))
- Accept scan responses that report the `simulation` or `validation` section as explicit `null` (which the API returns when only the other option is requested), instead of failing the response validation and dropping the scan result

## [7.1.0]

### Added

- Emit `transaction_type` on the transaction lifecycle events. ([#401](https://github.com/MetaMask/internal-snaps/pull/401))

### Changed

- `getAccountAssets` and `getAccountBalances` now fetch live assets and balances from the chain through the Snap's Solana RPC clients instead of returning persisted state. ([#432](https://github.com/MetaMask/internal-snaps/pull/432))
- Classify `transaction_type` for the unified swap/bridge flow with the shared `resolveFlowTransactionType` utility and the new optional `sourceAssetId`/`destAssetId` request options, carried through to `Transaction Finalized`. ([#439](https://github.com/MetaMask/internal-snaps/pull/439))
- Render the confirmation "Estimated changes" section with the shared `EstimatedChanges` component from `@metamask/snap-networks-utils` ([#384](https://github.com/MetaMask/internal-snaps/pull/384))
  - Estimated changes from the previous scan now stay visible while a confirmation re-scans, instead of showing a loading skeleton
- Render the confirmation security alert banner with the shared `TransactionAlert` component from `@metamask/snap-networks-utils` ([#409](https://github.com/MetaMask/internal-snaps/pull/409))
  - A "Checking for security issues" banner is now shown while the transaction scan is in progress, instead of no banner
- Render the confirmation network fee with the shared `Asset` component from `@metamask/snap-networks-utils` ([#427](https://github.com/MetaMask/internal-snaps/pull/427))
- Render the confirmation title with the shared `ActionHeader` component from `@metamask/snap-networks-utils` ([#436](https://github.com/MetaMask/internal-snaps/pull/436))
  - The sign message and sign-in screens now have the same spacing below the title as the transaction request screen

## [7.0.0]

### Added

- Add `signProofOfOwnershipBatch` for signing multiple proof-of-ownership messages in one request. ([#256](https://github.com/MetaMask/internal-snaps/pull/256))
- Add back the `endowment:assets` permission for the Solana scopes to the snap manifest, with no-op `onAssetsLookup`, `onAssetsConversion`, `onAssetHistoricalPrice`, and `onAssetsMarketData` entry points required to keep the permission ([#274](https://github.com/MetaMask/internal-snaps/pull/274))
- Report account synchronization failures to Sentry with the failing account IDs and their failure reasons ([#376](https://github.com/MetaMask/internal-snaps/pull/376))

### Changed

- **BREAKING:** Bump `@solana/kit` from `^6.9.0` to `^8.3.0` and the `@solana-program/*` clients (`compute-budget` `^0.18.1`, `system` `^0.14.1`, `token` `^0.16.1`, `token-2022` `^0.17.0`) to their Kit 8-compatible versions. ([#303](https://github.com/MetaMask/internal-snaps/pull/303))
- **BREAKING:** Update the Solana Name Service integration to SNS SDK v1 and the Kit 6.9-compatible Solana program clients ([#271](https://github.com/MetaMask/internal-snaps/pull/271))
- **BREAKING** Bump `@metamask/keyring-api` from `^23.7.0` to `^24.1.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/keyring-snap-sdk` from `^9.2.1` to `^10.0.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/snaps-sdk` from `^11.2.0` to `^12.0.1` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- Reduce `snap_getBip32Entropy` calls in `createAccounts` from two to one for `bip44:discover` by deriving the activity-check address locally from the already-fetched coin-type node, and parallelize the entropy fetch with the existing-accounts state read for all creation paths ([#304](https://github.com/MetaMask/internal-snaps/pull/304))
- Coalesce concurrent `AccountsSynchronizer.synchronize` calls for the same account set so duplicate in-flight syncs (e.g. simultaneous connection-recovery events across mainnet and devnet) share one run instead of fanning out redundant asset and transaction fetches ([#304](https://github.com/MetaMask/internal-snaps/pull/304))
- Migrate `trackError` and `withCatchAndThrowSnapError` to `@metamask/snap-networks-utils` `createSnapErrorHandling`, and add `getSnapProvider` for Snap RPC access
- Extract Snap-owned assets domain logic into `SnapAssetsAdapter`; `AssetsService` is a thin facade that delegates metadata, market data, fetch, persist, and account asset reads through the adapter (no Core routing yet). ([#121](https://github.com/MetaMask/internal-snaps/pull/121))
- Align `AssetsService` read API with `snap-networks-utils` / AssetsController shapes by adding `getAccountAssetByID`, `getAccountAssetsByIDs`, `getAccountAssetsByScope`, and `getAccountAssets`, and routing Keyring and Send through them (still Snap-owned storage). ([#120](https://github.com/MetaMask/internal-snaps/pull/120))
- Bump `@metamask/utils` from `^11.9.0` to `^11.11.9` ([#161](https://github.com/MetaMask/internal-snaps/pull/161))

### Removed

- **BREAKING** Remove the `onAssetsLookup`, `onAssetsConversion`, `onAssetHistoricalPrice`, and `onAssetsMarketData` asset handler entry points, along with the now-unused handler modules and the `endowment:assets` permission ([#261](https://github.com/MetaMask/internal-snaps/pull/261))
- **BREAKING** Remove `AssetsService.fetchAssetsMarketData` and `SnapAssetsAdapter.fetchAssetsMarketData`, the `TokenPricesService` class, and `PriceApiClient.getHistoricalPrices`, all of which were only used by the removed asset handlers ([#261](https://github.com/MetaMask/internal-snaps/pull/261))
- Remove the now-unused `PriceApiClient.getFiatExchangeRates` method and related `ExchangeRate` type, the unused `tokenPrices` unencrypted state field, the unused `fiatExchangeRates` and `historicalPrices` price API cache TTL options, and unused price API test mocks ([#261](https://github.com/MetaMask/internal-snaps/pull/261))

### Fixed

- **BREAKING:** Preserve dapp-origin `signTransaction` and `signAndSendTransaction` payloads by signing the decoded transaction directly ([#156](https://github.com/MetaMask/internal-snaps/pull/156))
- Prevent signing dapp transactions with expired blockhashes, and refresh the blockhash for MetaMask-originated transactions before signing. ([#183](https://github.com/MetaMask/internal-snaps/pull/183))
- Tolerate unknown fields in the Price API spot price and Token API metadata responses so that new fields
  added by the API no longer fail validation ([#321](https://github.com/MetaMask/internal-snaps/pull/321))
- Emit an `AccountTransactionsUpdated` keyring event with a pending `unconfirmed` transaction immediately after broadcasting.

## [6.0.0]

### Changed

- Bump `@metamask/key-tree` from `9.1.2` to `^10.1.1` ([#133](https://github.com/MetaMask/internal-snaps/pull/133))

### Removed

- **BREAKING:** Removed the legacy snap-hosted send dialog (`startSendTransactionFlow` RPC and `features/send` UI) ([#130](https://github.com/MetaMask/internal-snaps/pull/130))
- **BREAKING:** Removed the deprecated `getFeeForTransaction` RPC ([#130](https://github.com/MetaMask/internal-snaps/pull/130))

## [5.0.1]

### Fixed

- Fixed small USDC-to-SOL swaps being incorrectly displayed as sends in activity ([#108](https://github.com/MetaMask/internal-snaps/pull/108))

## [5.0.0]

### Changed

- **BREAKING:** Re-licensed split into LICENSE.MIT or LICENSE.APACHE2 files (SPDX expression unchanged) ([#72](https://github.com/MetaMask/internal-snaps/pull/72))
- This package was migrated from [snap-solana-wallet](https://github.com/MetaMask/snap-solana-wallet). See the source repository for the original [changelog](https://github.com/MetaMask/snap-solana-wallet/blob/main/packages/snap/CHANGELOG.md). ([#72](https://github.com/MetaMask/internal-snaps/pull/72))

[Unreleased]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.5.0...HEAD
[7.5.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.4.0...@metamask/solana-wallet-snap@7.5.0
[7.4.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.3.0...@metamask/solana-wallet-snap@7.4.0
[7.3.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.2.0...@metamask/solana-wallet-snap@7.3.0
[7.2.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.1.0...@metamask/solana-wallet-snap@7.2.0
[7.1.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@7.0.0...@metamask/solana-wallet-snap@7.1.0
[7.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@6.0.0...@metamask/solana-wallet-snap@7.0.0
[6.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@5.0.1...@metamask/solana-wallet-snap@6.0.0
[5.0.1]: https://github.com/MetaMask/internal-snaps/compare/@metamask/solana-wallet-snap@5.0.0...@metamask/solana-wallet-snap@5.0.1
[5.0.0]: https://github.com/MetaMask/internal-snaps/releases/tag/@metamask/solana-wallet-snap@5.0.0
