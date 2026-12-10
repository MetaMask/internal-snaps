# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Report `account_type: 'snap'` on every tracked event, so the shared transaction lifecycle events match the EVM `account_type` enum and the property is queryable ([#773](https://github.com/MetaMask/internal-snaps/pull/773))
  - Previously the Keyring CAIP account type was reported, which is not a member of that enum

[Unreleased]: https://github.com/MetaMask/internal-snaps/
