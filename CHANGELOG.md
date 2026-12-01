# Changelog

Notable changes to the Rain web SDK, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). An entry a host must act on starts with
**Breaking:** and carries a migration note.

## [Unreleased]

## [5.0.0-beta.2] - 2026-11-30

First public beta, published to npm under `@rainxyz` on the `beta` dist-tag, on the same major as
the iOS and Android SDKs. Pin the exact version during the beta; see
[Installation](README.md#installation).

### Added

- `@rainxyz/core`, `@rainxyz/turnkey`, `@rainxyz/wallet`, `@rainxyz/portal`, `@rainxyz/privy` and
  `@rainxyz/react`.

### Known issues

- The Rain wallet's contact attach, `sendContactVerificationCode` followed by
  `confirmContactVerification`, replaces the account's email address or phone number instead of
  adding a second one. The old contact then no longer logs in to the account. Tell users that an
  attach replaces their current contact.
