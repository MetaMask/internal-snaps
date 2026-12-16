# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Classify `keyring_signTransaction` analytics by XRPL type (Payment → Send when same currency; TrustSet / MPTokenAuthorize → TokenApprove or TokenDisapprove; otherwise Unknown) instead of hardcoding Send
- Classify cross-currency Payment (`SendMax` vs `Amount`) as Swap for `keyring_signTransaction` analytics

[Unreleased]: https://github.com/MetaMask/internal-snaps/
