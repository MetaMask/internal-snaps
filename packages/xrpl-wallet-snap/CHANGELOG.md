# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- `getMaxSendableAmount` returns the whole balance of the asset being sent when XRP cannot cover the fee, instead of `0`. The client can offer it as Max and `onAmountInput` reports the shortfall. ([#797](https://github.com/MetaMask/internal-snaps/pull/797))

[Unreleased]: https://github.com/MetaMask/internal-snaps/
