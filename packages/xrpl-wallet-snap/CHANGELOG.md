# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Stop retrying missing XRPL track-cron txs once `LastLedgerSequence` has passed or max attempts are exhausted; Batch settlement continues to roll up inner legs via `fetchTransaction` ([#789](https://github.com/MetaMask/internal-snaps/pull/789))

[Unreleased]: https://github.com/MetaMask/internal-snaps/
