# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Uncategorized

- chore(deps): bump `@metamask/snaps-sdk` from `^12.0.1` to `^13.1.0` ([#730](https://github.com/MetaMask/internal-snaps/pull/730))

## [1.0.0]

### Added

- Add `getBanner` and `logBannerInteraction` `onClientRequest` methods to refresh Braze banners via `POST /api/v3/banners/sync`, return sanitized banner metadata without HTML, and flush deduplicated banner interactions and custom events (`Banner Display`, `Banner Select`, `Banner Dismissed`). ([#738](https://github.com/MetaMask/internal-snaps/pull/738))

## [0.1.0]

### Added

- Initial package release ([#721](https://github.com/MetaMask/internal-snaps/pull/721), [#722](https://github.com/MetaMask/internal-snaps/pull/722))

[Unreleased]: https://github.com/MetaMask/internal-snaps/compare/@metamask/braze-snap@1.0.0...HEAD
[1.0.0]: https://github.com/MetaMask/internal-snaps/compare/@metamask/braze-snap@0.1.0...@metamask/braze-snap@1.0.0
[0.1.0]: https://github.com/MetaMask/internal-snaps/releases/tag/@metamask/braze-snap@0.1.0
