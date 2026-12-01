# Platform parity

This page lists every host-facing type on iOS, Android and the web side by side, then every place the
web SDK behaves differently from native. The rule is the RainWallet parity audit's: the words must
match, the casing should not.

## How parity is pinned

| Contract | Pinned by |
| --- | --- |
| Error codes and meanings (`RAIN_101`…`RAIN_502`) | `rain-core-web/test/RainError.test.ts`, plus `pnpm check:parity`, which diffs `parity/web.json` against `parity/ios.json` and `parity/android.json` |
| Public surface | `pnpm check:api`: one api-extractor report per entry point (`rain-*/api/*.api.md`); CI fails on an uncommitted change |
| Host-facing names and members | `parity/web.json`, generated from the API reports (`pnpm parity:update`) |
| Export formats, EIP-712 hashes, withdraw calldata, Solana instruction encoding | Golden vectors in `rain-core-web/test/goldens.test.ts` and `solana.test.ts`, and in the Turnkey and wallet tests |
| Broadcast chain list, Auth Pull chains and tokens, token registry, sentinel ids | Shared fixtures in the package tests |
| No vendor in core; adapters isolated; no Turnkey type in `@rainxyz/wallet` | `pnpm check:deps` (dependency-cruiser) and `pnpm check:neutrality` |

The native manifests in `parity/` carry error codes only, copied from each repo's `RainError`
source. Names join the diff once the native repos generate their own manifests.

## Naming conventions

| Native | Web |
| --- | --- |
| Sealed class / enum with payloads | Discriminated union on `status` or `type` (`{ status: "active", expiresAtEpochSeconds }`) |
| Enum | `as const` object plus a string-literal union (`Capability.export === "export"`) |
| `suspend` / `async throws` | `Promise` |
| `Flow` / Combine publisher | `subscribe(listener)` returning an unsubscribe function, plus the `current…()` getter |
| Durations in seconds (`TimeInterval`) or `Duration` | Milliseconds with an `Ms` suffix (`initialRetryDelayMs`, `timeoutMs`) |
| `Decimal` / `BigDecimal` amounts | Decimal strings (`"1.5"`); base units as `bigint` |
| Positional parameters | One options object for calls with more than three arguments, keyed by the native parameter names |
| `RainSdk.Builder` | `RainSdkBuilder`, from `RainSdk.builder()` |
| `ProviderId.RAIN` / `.rain` | `ProviderId.rain` |
| `Token.Native` / `.native` | `Token.native` |

## Types

### Core

| iOS (`RainCore`) | Android (`rain-core-android`) | Web (`@rainxyz/core`) |
| --- | --- | --- |
| `RainSdk` | `RainSdk` | `RainSdk` |
| `RainSdk.Builder` | `RainSdk.Builder` | `RainSdkBuilder` |
| `RainClient` | `RainClient` | `RainClient` |
| `WalletProvider` | `WalletProvider` | `WalletProvider` |
| `ProviderDescriptor` | `ProviderDescriptor` | `ProviderDescriptor` |
| `ProviderId` | `ProviderId` | `ProviderId` |
| `ProviderContext` | `ProviderContext` | `ProviderContext` |
| `Capability` | `Capability` | `Capability` |
| `RainChain` | `RainChain` | `RainChain` |
| `NetworkConfig` | `NetworkConfig` | `NetworkConfig` |
| `NativeCurrency` | `NativeCurrency` | `NativeCurrency` |
| `Token` | `Token` | `Token` |
| `TokenInfo` | `TokenInfo` | `TokenInfo` |
| `Balance` | `Balance` | `Balance` |
| `RainWithdrawAddresses` | `RainWithdrawAddresses` | `RainWithdrawAddresses` |
| `RainAdminSignature` | `RainAdminSignature` | `RainAdminSignature` |
| `RainEIP712Message` | `RainEIP712Message` | `RainEIP712Message` |
| `RainPreparedWithdrawal` | `RainPreparedWithdrawal` | `RainPreparedWithdrawal` |
| `RainTransactionParameters` | `RainTransactionParameters` | `RainTransactionParameters` |
| `UnsignedSolanaTransfer` | `UnsignedSolanaTransfer` | `UnsignedSolanaTransfer` |
| `RainTransaction` | `RainTransaction` | `RainTransaction` |
| `RainTransactionCategory` | `RainTransactionCategory` | `RainTransactionCategory` |
| `RainTransactionOrder` | `RainTransactionOrder` | `RainTransactionOrder` |
| `RainTokenTransferResult` | `RainTokenTransferResult` | `RainTokenTransferResult` |
| `RainTokenApprovalResult` | `RainTokenApprovalResult` | `RainTokenApprovalResult` |
| `RainTokenAllowance` | `RainTokenAllowance` | `RainTokenAllowance` |
| `RainAuthPullConfig` | `RainAuthPullConfig` | `RainAuthPullConfig` |
| `RainAuthPullChains` | `RainAuthPullChains` | `RainAuthPullChains` |
| `RainError` (enum; `code: String`) | `RainError` (sealed) + `RainErrorCode` | `RainError` (class hierarchy) + `RainErrorCode` |
| `RainLogger` | Timber | `RainLogSink` via `RainSdkBuilder.logger`, `consoleLogSink` |
| `AmountHelpers` | `EthereumConverter` | `toBaseUnits` / `fromBaseUnits` |
| per-provider session policy structs | per-provider session policy classes | `SessionPolicy` / `SessionPolicyOptions`, aliased per provider |

### Rain wallet

| iOS (`RainWallet`) | Android (`rain-wallet-android`) | Web (`@rainxyz/wallet`) |
| --- | --- | --- |
| `RainProvider` | `RainProvider` | `RainProvider` |
| `RainWalletConfig` | `RainWalletConfig` | `RainWalletConfig` (requires `environment`, `authTokenProvider`) |
| `RainWalletEnvironment` | `RainWalletEnvironment` | `RainWalletEnvironment` |
| `RainWalletContact` | `RainWalletContact` | `RainWalletContact` (`{ email }` / `{ phone }`) |
| `RainWalletLoginOutcome`, `RainWalletMaskedContact` | `RainWalletLoginOutcome`, `RainWalletMaskedContact` | `RainWalletLoginOutcome`, `RainWalletMaskedContact` |
| `RainWalletAuthState` | `RainWalletAuthState` | `RainWalletAuthState` |
| `RainWalletSessionState` | `RainWalletSessionState` | `RainWalletSessionState` |
| `RainWalletSessionPolicy` | `RainWalletSessionPolicy` | `RainWalletSessionPolicy` |
| `RainWalletKeyAccount` | `RainWalletKeyAccount` | `RainWalletKeyAccount` |
| — | — | `RainWalletExportFrame`, `RainWalletExportFrameOptions` |

### Turnkey, Portal, Privy

| iOS | Android | Web |
| --- | --- | --- |
| `TurnkeyProvider`, `TurnkeyConfig` | `TurnkeyProvider`, `TurnkeyConfig` | `TurnkeyProvider`, `TurnkeyConfig` |
| `TurnkeySessionPolicy`, `TurnkeySessionState` | `TurnkeySessionPolicy`, `TurnkeySessionState` | `TurnkeySessionPolicy`, `TurnkeySessionState` |
| `TurnkeyKeyFamily` (SPI) | `TurnkeyKeyFamily` (internal API) | `TurnkeyKeyAccount` (public: BYO export) |
| `TurnkeyAuthState`, `TurnkeyLoginContact` (`@_spi(RainWallet)`) | `TurnkeyAuthState` (`@InternalRainTurnkeyApi`) | `@rainxyz/turnkey/internal` |
| `TurnkeyLoginOutcome`, `TurnkeyMaskedContact` (`@_spi(RainWallet)`) | `TurnkeyLoginOutcome`, `TurnkeyMaskedContact` (`@InternalRainTurnkeyApi`) | `TurnkeyLoginOutcome`, `TurnkeyMaskedContact` (`@rainxyz/turnkey/internal`) |
| internal | internal | `TurnkeyBroadcastChains` (public) |
| — | — | `ExportFrame`, `ExportFrameOptions`, `DEFAULT_EXPORT_FRAME_URL` |
| `PortalProvider`, `PortalConfig`, `PortalSessionPolicy`, `PortalSessionState` | same | same, plus `PortalClient` and its option and result types |
| `PrivyProvider`, `PrivyConfig`, `PrivySessionPolicy`, `PrivySessionState` | same | same, plus `PrivyEthereumWallet`, `PrivySolanaWallet`, `Eip1193Provider` |

### Web only

| Web | Why |
| --- | --- |
| `isRainError(error)` | `instanceof` fails when a bundle holds two copies of the package; this checks a `Symbol.for` brand. |
| `Subscribable<T>`, `ProviderSessionState` | The publisher replacement, and the session union every descriptor shares. |
| `QrCodeOptions`, `QrCodeFormat` | `generateAddressQRCode` returns a PNG `Blob`, a data URL or SVG markup. |
| `@rainxyz/react`: `RainSdkProvider`, `useRainSdk`, `useRainClient`, `useRainWalletAuth`, `useSessionState`, `useAuthPullChains` | Headless React bindings. Not named `RainProvider`, which is the wallet descriptor. |
| `SDK_VERSION` | The package version at build time. |

### Native only

| Native | Web equivalent |
| --- | --- |
| iOS `RainTransactionFeeEstimatingProvider`, `RainTypedDataSignerProvider`, `RainSolanaTransfersProvider` | Folded into `WalletProvider` as required or optional members (`sendSolanaTransaction?`, `sponsorsFees?`, `requireSendSupport?`). |
| iOS `TokenMetadataStore` (actor) | Internal; `rain.tokenMetadata(…)` is the public read. |
| Android `RainProvider(application, config)` | `new RainProvider(config)`; the web needs no application object. |

## Behavior differences

Each item is a deliberate web divergence, a gap the web can't close, or native behavior the web
doesn't copy.

### Core

- **Amounts are strings.** A `number` amount throws `InvalidAmount` (`RAIN_406`) at runtime as well
  as failing to type-check.
- **`RainEIP712Message.salt` is a `Uint8Array`** (native `Data` / `ByteArray`); `saltHex` gives hex.
- **`generateAddressQRCode`** takes `format` and returns a `Blob` or string; native returns PNG data.
- **No RPC request follows a redirect.** Native follows one unless it changes scheme. A browser's
  `fetch` can only follow every redirect or none.

### Turnkey (`@rainxyz/turnkey`)

- **Key export is public in BYO mode.** Native BYO Turnkey has no export; the web exposes the frame
  and value methods on `TurnkeyProvider` too.
- **Export renders in an iframe by default.** Native returns the decrypted value. The web mounts
  Turnkey's export frame so page scripts never see it; `*Value()` returns the string and is
  documented as unsafe.
- **Status polling is Rain's.** The adapter polls `getSendTransactionStatus` itself (as native does)
  rather than using `@turnkey/core`'s `pollTransactionStatus`, so a failed status read surfaces
  as `TransactionPending` with the status id.
- **A failed send is not read back.** iOS looks the send up in Turnkey's activity log after a 401,
  408 or 429 and resumes it when found. The web reports those as `RAIN_305`.
- **History prefers Turnkey's indexed history** (`listEthTransactionHistory` /
  `listSolTransactionHistory`, which include receives) and falls back to the activity log, which
  iOS uses alone.
- **`currentSessionState()` is the last state seen**: `loading` until the first subscription or
  wallet call reads the session. Native reads the vendor's published state synchronously.
- **The BYO session monitor polls** every 15 s, plus a timer at expiry, because `@turnkey/core` has
  no session publisher to observe.
- **Solana RPC goes through core's client** for signature recovery and node balance discovery.

### Rain wallet (`@rainxyz/wallet`)

- **Sessions are shared across tabs.** Login and logout propagate over `BroadcastChannel`, and
  refresh runs under a Web Lock, so one tab refreshes at a time.
- **Passkey login and signup refuse over any live session** (`InvalidConfig`), not only a live
  passkey session. An expired session is cleared and the ceremony proceeds. `@turnkey/core` has no
  per-attempt session key to juggle, so native's session dance has no web counterpart.
- **A timeout or rate limit on the first login after a passkey signup throws.** Native falls back to
  a passkey prompt there (Android on any 4xx, iOS on any failure).
- **No login revokes other sessions.** rain-api's `/login` doesn't, and `@turnkey/core`'s passkey
  login takes no such option.
- **Passkeys take no anchor** and must run inside a user gesture (Safari). `passkeyDomain` must be
  the page's hostname or a parent of it; there is no association file.
- **A wrong login code keeps the attempt open**, as on native; the pending challenge is cleared only
  after the code verifies.
- **One vendor client per page.** Turnkey's client and session storage are per origin, so a page
  holds one managed client, and `RainProvider` and `TurnkeyProvider` can't both be registered.

### Portal (`@rainxyz/portal`)

- **An out-of-range `sessionPolicy` throws** `InvalidConfig` from the constructor; native clamps.
- **Address reads ignore the chain**: Portal's web client has one EIP-155 address.
- **Native-symbol fallback** applies on chains missing from the registry.
- **EVM only**, as on native.

### Privy (`@rainxyz/privy`)

- **No passive session watcher and no `unverified` state.** Privy's web SDK exposes wallets through
  React hooks, not a session object, so the state is `loading`, `active` or `unauthenticated`.
- **`refreshSession()` is an `eth_accounts` probe** of the embedded wallet.
- **History is empty.** Privy's web SDK has no transaction history API.
- **Solana broadcasts through Rain's RPC** after Privy signs. EVM sends go through Privy's EIP-1193
  provider after a serialized `switchChain`.

### React (`@rainxyz/react`)

- The single entry carries a `"use client"` banner, so every export is a client module.
  `useRainClient` reports `loading` during server rendering.

## Known gaps

- **`@internal` members are not stripped** from the published `.d.ts`. The API reports flag them,
  and `@rainxyz/turnkey/internal` is a separate subpath, but no trimmed rollup is published.
- **Native name manifests don't exist yet**, so `check:parity` diffs error codes only.
- **Golden vectors are copied** from the native test suites into the web tests. There's no generated
  `fixtures/` folder until the native repos have generators.
- **HTTP is faked by injection**, not msw: tests pass fake JSON-RPC clients and vendor clients
  through the same seams the adapters use.
- **The live demo e2e** (`example/web/e2e/live.spec.ts`) creates real sandbox accounts, so it runs
  only with `RAIN_E2E_LIVE=1`. CI runs the smoke suite and doesn't fail when the live tests skip.
