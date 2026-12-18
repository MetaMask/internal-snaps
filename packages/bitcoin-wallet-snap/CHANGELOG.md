# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add `failurePhase` to the error data of the `signPsbt`, `sendTransfer`, and `broadcastPsbt` keyring methods, so clients can classify dApp transaction failures without parsing the error message: `validation` for request validation, `confirmation` for a rejected confirmation, `broadcast` for broadcast failures, and `snap_rpc` for other failures inside the snap ([#809](https://github.com/MetaMask/internal-snaps/pull/809))

### Changed

- The "Transaction Finalized" event reports its terminal status as `status` instead of `transaction_status`, matching the EVM clients and the value the shared transaction events declare ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
- A plain transfer is reported as `transaction_type: 'simpleSend'` instead of `send`, the value the shared transaction events declare ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
- Report `source` and `referrer` on every tracked event, following the EVM clients: `source` is `user` when MetaMask or a background job started the transaction and `dapp` when a dapp requested it, and `referrer` carries the origin ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
- Rejecting the confirmation of `signPsbt` or `sendTransfer` now throws a `UserRejectedRequestError` (code `4001`) instead of an internal error, the value EIP-1193 providers declare for a rejected request ([#809](https://github.com/MetaMask/internal-snaps/pull/809))

### Removed

- Removed the unused inscriptions/ordinals support: the `MetaProtocolsClient` and `Inscription` types, the `AccountState.inscriptions` field, and the frozen-UTXO exclusion (`getFrozenUTXOs` and `TransactionBuilder.unspendable`) ([#752](https://github.com/MetaMask/internal-snaps/pull/752))

### Fixed

- `getMaxSendableAmount` returns the whole spendable balance when the network fee cannot be covered, instead of `0` ([#797](https://github.com/MetaMask/internal-snaps/pull/797))
- The handler fallback no longer re-wraps an error that is already tagged with a `failurePhase`, which dropped its code and data; tagged errors now reach the caller unchanged ([#809](https://github.com/MetaMask/internal-snaps/pull/809))

## [3.5.0]

### Changed

- The account repair scan now only repairs selected accounts; unselected accounts stay pending until they are selected ([#718](https://github.com/MetaMask/internal-snaps/pull/718))

### Fixed

- Load only the selected wallets in `synchronizeAccounts` and `syncSelectedAccounts` instead of every stored wallet, reducing WASM memory use for users with many wallets ([#718](https://github.com/MetaMask/internal-snaps/pull/718))

## [3.4.0]

### Added

- Add the `getMaxSendableAmount` client request method, returning the maximum amount that can be sent for BTC: the spendable balance minus the network fee, or `0` when no amount can pass ([#587](https://github.com/MetaMask/internal-snaps/pull/587))

### Changed

- Report Esplora and Price API outages through the shared fetch policy ([#643](https://github.com/MetaMask/internal-snaps/pull/643))
  - Slow or failing requests now emit `Snap Service Degraded` and `Snap Service Unavailable` Segment events. Esplora events are tagged with the network's CAIP-2 chain ID.
  - Price API give-ups are sent to Sentry without URLs, request params or response data. Esplora give-ups are still reported by their callers, as before.
  - Errors the policy already reported, including open-circuit rejections during account synchronization, are no longer sent to Sentry a second time.
- `onAmountInput` now rejects the full spendable balance unless the amount covers the fee, matching `getMaxSendableAmount`; amount probes no longer drain the wallet ([#645](https://github.com/MetaMask/internal-snaps/pull/645))
- `onAmountInput` now estimates the send fee and rejects amounts that cannot cover it, including when `toAddress` is omitted ([#586](https://github.com/MetaMask/internal-snaps/pull/586))

### Removed

- Removed the exported types `Config` and `SnapConfig`, and the `export` keyword from 38 declarations that were only used within their own module: the `CronHandler`, `RpcHandler`, and `KeyringRequestHandler` request/response types (except `SignPsbtResponse`, which remains exported), the keyring request structs composed into `BtcWalletRequestStruct`, `caipToAddressType`, the `mappings.ts` types, the JSX component prop types, `Purpose`, `Slip44`, and `BroadcastResult`. ([#610](https://github.com/MetaMask/internal-snaps/pull/610))

### Fixed

- BDK wallet errors now display their English message instead of a raw placeholder: renamed the mistyped `MmssingNonWitnessUtxo` locale key to `missingNonWitnessUtxo` and added the missing English messages for the `descriptor`, `policy`, `spendingPolicyRequired`, `version0`, `version1Csv`, `lockTime`, `rbfSequenceCsv`, `missingKeyOrigin`, `miniscriptPsbt`, and `unknownHrp` BDK error codes ([#610](https://github.com/MetaMask/internal-snaps/pull/610))

## [3.3.0]

### Changed

- Retry transient Bitcoin indexer, price API, and signed transaction broadcast failures with the shared fetch policy, and treat duplicate broadcasts as successful. ([#530](https://github.com/MetaMask/internal-snaps/pull/530))

### Fixed

- Fix formatting of small Bitcoin balances to avoid scientific notation. ([#543](https://github.com/MetaMask/internal-snaps/pull/543))

## [3.2.0]

### Added

- Populate the `transaction_type` and `transaction_status` properties on the transaction lifecycle tracking events, with `transaction_status` set to `confirmed` on `Transaction Finalized`. ([#393](https://github.com/MetaMask/internal-snaps/pull/393), [#404](https://github.com/MetaMask/internal-snaps/pull/404))
- Classify `transaction_type` for the unified swap/bridge flow with the shared `resolveFlowTransactionType` utility and the new optional `sourceAssetId`/`destAssetId` request options on `signAndSendTransaction`, reporting `swap` for a same-chain trade and `bridgeSend` for a cross-chain trade on `Transaction Submitted` ([#440](https://github.com/MetaMask/internal-snaps/pull/440))

### Fixed

- Stop building zero-fee Bitcoin transactions when the fee estimator returns a zero or fractional sub-1 sat/vB rate. ([#417](https://github.com/MetaMask/internal-snaps/pull/417))

## [3.1.0]

### Added

- Add `signProofOfOwnershipBatch` for signing multiple proof-of-ownership messages in one request. ([#266](https://github.com/MetaMask/internal-snaps/pull/266))
- Emit `Transaction Added`, `Transaction Approved`, and `Transaction Rejected` tracking events from Bitcoin transaction confirmations ([#328](https://github.com/MetaMask/internal-snaps/pull/328), [#329](https://github.com/MetaMask/internal-snaps/pull/329))
- Report account synchronization failures to Sentry with the failing account IDs and their failure reasons ([#375](https://github.com/MetaMask/internal-snaps/pull/375))

### Fixed

- Populate the `from` address of receive transactions by resolving the addresses that funded them through the chain indexer. Bitcoin inputs only reference a previous outpoint, so the sender was previously left empty. ([#372](https://github.com/MetaMask/internal-snaps/pull/372))

## [3.0.0]

### Added

- Repair every account that existed before the update with one full scan, one account per sync run, advancing only after each scan succeeds, so funds on previously unwatched addresses are found even if a scan is interrupted ([#226](https://github.com/MetaMask/internal-snaps/pull/226))
- Emit a `Missed Transactions Discovered` tracking event when a repair scan finds transactions that routine sync did not know about ([#226](https://github.com/MetaMask/internal-snaps/pull/226))

### Changed

- **BREAKING** Bump `@metamask/keyring-api` from `^23.7.0` to `^24.1.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/keyring-snap-sdk` from `^9.2.1` to `^10.0.0` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- **BREAKING** Bump `@metamask/snaps-sdk` from `^11.2.0` to `^12.0.1` ([#214](https://github.com/MetaMask/internal-snaps/pull/214))
- Reduce `keyring_createAccounts` entropy RPCs from one per account to one per distinct parent path by fetching the account-level parent node once and deriving hardened children locally ([#221](https://github.com/MetaMask/internal-snaps/pull/221))
  - The private parent node is held transiently in memory during the batch — the same trust boundary as the previous per-account implementation — and children are neutered before descriptor construction.
  - The creation concurrency throttle is removed: with derivation local, the remaining per-account work is synchronous WASM wallet construction.
- Reduce full-state round trips during batch account creation: the insert step reuses the state snapshot loaded by the existing-accounts lookup instead of re-reading both account maps, and the two state writes now run in parallel ([#221](https://github.com/MetaMask/internal-snaps/pull/221))
- Process the entire requested account range as a single batch instead of chunks of 100, so the existing-accounts lookup and state I/O happen once per request ([#221](https://github.com/MetaMask/internal-snaps/pull/221))
- Split the chain `stopGap` configuration into `{ discovery: 5, scan: 20 }` so account discovery keeps the cheap probe while full account scans use the BIP44 gap limit ([#224](https://github.com/MetaMask/internal-snaps/pull/224))

### Removed

- **BREAKING** Turn the `onAssetsLookup`, `onAssetsConversion`, `onAssetHistoricalPrice`, and `onAssetsMarketData` entry points into no-ops ([#260](https://github.com/MetaMask/internal-snaps/pull/260), [#274](https://github.com/MetaMask/internal-snaps/pull/274))

### Fixed

- **BREAKING:** Add the required `BitcoinAccount.isChange` method, and filter send movements on the internal (change) keychain instead of on ownership, so Bitcoin self-sends report their recipient instead of rendering as "Sent / To Unknown" ([#322](https://github.com/MetaMask/internal-snaps/pull/322))
- Coalesce concurrent account synchronization runs so stacked triggers (the 30s cronjob, `onActive`, and background events scheduled by `setSelectedAccounts`) share one run instead of duplicating network fetches, state writes, and keyring events ([#221](https://github.com/MetaMask/internal-snaps/pull/221))
- Fix account deletion failing against keyring v2 clients by removing the `AccountDeleted` event emission from the delete flow ([#221](https://github.com/MetaMask/internal-snaps/pull/221))
  - v2 clients reject v1 lifecycle events, which aborted the deletion before the account was removed from state. Deletion is client-initiated in v2, so no event is needed.
- Reveal and persist the wallet's own output scripts when signing a PSBT, so change from partner-supplied templates is always covered by routine sync ([#225](https://github.com/MetaMask/internal-snaps/pull/225))
- Ensure certain errors are stringified correctly ([#179](https://github.com/MetaMask/internal-snaps/pull/179))
- Keep the template output order when filling a PSBT ([#157](https://github.com/MetaMask/internal-snaps/pull/157))
  - A template output belonging to the wallet is now only used as the drain output when it is the last output. Previously any such output was moved to the end of the transaction, silently reordering templates that place change before another output.
  - Filling a PSBT now fails with a `ValidationError` when the built transaction does not reproduce every template output, at its original index, with its original value. The drain output is exempt from the value check, since it absorbs the remaining balance by design. Only a single appended output is tolerated, and it has to belong to the wallet. Previously only the output count was compared, so a divergent transaction could be signed and broadcast.

## [2.0.1]

### Fixed

- Fix `onKeyringRequest` responses to correctly return `Json` directly (v2 protocol) instead of v1's `{ pending: false, result }` envelope ([#100](https://github.com/MetaMask/internal-snaps/pull/100))
- Bump `@metamask/utils` from `^11.9.0` to `^11.11.9` ([#161](https://github.com/MetaMask/internal-snaps/pull/161))

## [2.0.0] [DEPRECATED]

### Added

- Add support for keyring API v2, including `bip44:derive-path`, `bip44:derive-index`, `bip44:derive-index-range`, and `bip44:discover` account creation types ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Add `exportAccount` method supporting WIF (base58) private key export ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Add `parseDerivationPath` to validate and parse BIP-44 derivation paths for native segwit (BIP-84) accounts ([#43](https://github.com/MetaMask/internal-snaps/pull/43))

### Changed

- **BREAKING** Remove v1 keyring API support (`createAccount`, v1 `Keyring` interface) in favour of v2 ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- **BREAKING:** Re-licensed split into LICENSE.MIT or LICENSE.APACHE2 files (SPDX expression unchanged) ([#75](https://github.com/MetaMask/internal-snaps/pull/75))
- Migrate `KeyringHandler` to implement `KeyringSnapRpc` from `@metamask/keyring-api/v2` ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Update `snap.manifest.json` to declare `derivePath` capability in the `bip44` keyring block ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Mark accounts as exportable in the keyring account mapping ([#43](https://github.com/MetaMask/internal-snaps/pull/43))
- Bump `@metamask/snaps-cli` from `^8.3.0` to `^8.4.1` ([#56](https://github.com/MetaMask/internal-snaps/pull/56))
- Bump `@metamask/keyring-api` from `^23.2.0` to `^23.7.0` ([#56](https://github.com/MetaMask/internal-snaps/pull/56))
- Bump `@metamask/keyring-snap-sdk` from `^8.0.0` to `^9.2.1` ([#56](https://github.com/MetaMask/internal-snaps/pull/56))
- Bump `@metamask/snaps-sdk` from `11.1.1` to `11.2.0` ([#56](https://github.com/MetaMask/internal-snaps/pull/56))

## [1.15.2]

### Fixed

- Fixed RPC endpoints for mainnet and testnet ([#37](https://github.com/MetaMask/internal-snaps/pull/37))
  - Endpoints introduced in version `1.15.1` were causing frequent 429 HTTP errors.

## [1.15.1] [DEPRECATED]

### Changed

- This package was migrated from [snap-bitcoin-wallet](https://github.com/MetaMask/snap-bitcoin-wallet). See the source repository for the original [changelog](https://github.com/MetaMask/snap-bitcoin-wallet/blob/main/packages/snap/CHANGELOG.md).

[Unreleased]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.5.0...HEAD
[3.5.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.4.0...@metamask/bitcoin-wallet-snap@3.5.0
[3.4.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.3.0...@metamask/bitcoin-wallet-snap@3.4.0
[3.3.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.2.0...@metamask/bitcoin-wallet-snap@3.3.0
[3.2.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.1.0...@metamask/bitcoin-wallet-snap@3.2.0
[3.1.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@3.0.0...@metamask/bitcoin-wallet-snap@3.1.0
[3.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@2.0.1...@metamask/bitcoin-wallet-snap@3.0.0
[2.0.1]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@2.0.0...@metamask/bitcoin-wallet-snap@2.0.1
[2.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@1.15.2...@metamask/bitcoin-wallet-snap@2.0.0
[1.15.2]: https://github.com/MetaMask/internal-snaps/compare/@metamask/bitcoin-wallet-snap@1.15.1...@metamask/bitcoin-wallet-snap@1.15.2
[1.15.1]: https://github.com/MetaMask/internal-snaps/releases/tag/@metamask/bitcoin-wallet-snap@1.15.1
