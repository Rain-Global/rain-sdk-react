# Rain SDK for the web: method reference

Every public entry point, grouped by type. For the end-to-end flows see the [README](../README.md);
for the generated, exhaustive surface see each package's `api/*.api.md` report.

Conventions that hold everywhere:

- **Amounts** are decimal strings in whole token units (`"1.5"`). A `number` is rejected with
  `InvalidAmount` (`RAIN_406`), and so is an amount finer than the token's decimals. Base-unit
  values are `bigint`.
- **Fees** are decimal strings in the chain's native currency (ETH, SOL, …).
- **Chain ids** are numbers: EIP-155 for EVM, and `900` / `901` / `902` for Solana mainnet, devnet
  and testnet (`RainChain`).
- **Calls with more than three arguments** take one options object whose keys are the native
  parameter names.
- **Every rejection is a `RainError`.** Vendor errors are mapped inside the adapter and never
  surface raw.

## RainSdk

The registry. Build one with `RainSdk.builder()`, then resolve wallet-bound clients from it.

### Properties

| Member             | Type                                | Description                                                                 |
| ------------------ | ----------------------------------- | --------------------------------------------------------------------------- |
| `providers`        | `readonly ProviderDescriptor[]`     | Registered descriptors, in registration order.                              |
| `providerIds`      | `ReadonlySet<ProviderId>`           | Registered ids.                                                             |
| `authPullChainIds` | `ReadonlySet<number>`               | Chains an Auth Pull approval is accepted on: the config's chains that have an RPC endpoint. Empty without `authPullConfig`. |

### Methods

| Method | Returns | Description |
| --- | --- | --- |
| `RainSdk.builder()` | `RainSdkBuilder` | Starts a builder. |
| `provider(id)` | `Promise<RainClient>` | Resolves the registered provider. Resolution is lazy and cached: concurrent calls share one in-flight promise, and a failed resolution is retried on the next call. Throws `ProviderNotRegistered` (`RAIN_102`) for an unknown id. |
| `first(predicate)` | `Promise<RainClient>` | Resolves the first registered descriptor matching `predicate`, for example `(d) => d.capabilities.has(Capability.export)`. |
| `tokenMetadata(chainId, address)` | `Promise<TokenInfo \| null>` | Name, symbol and decimals for a token: built-in registry, then registered tokens, then on-chain reads. `null` when decimals can't be established; never guesses. Throws `InvalidConfig` for a malformed address, a chain with no RPC endpoint, or on-chain decimals outside 0–77. Solana answers from the registry only. |
| `registerTokens(tokens)` | `Promise<void>` | Validates the whole list, then stores it. EVM addresses are `0x` plus 40 hex characters, EIP-55 checksummed when mixed-case; Solana mints are base58 that decodes to 32 bytes; decimals are 0–77. Built-in tokens can't be overridden. |
| `reset()` | `void` | Evicts resolved clients; the next `provider(id)` resolves again. |
| `close()` | `void` | Terminal. Resets, then closes every descriptor. Afterwards `provider`, `first`, `tokenMetadata` and `registerTokens` throw `SdkNotInitialized` (`RAIN_101`). |

### Wallet-agnostic transaction building

These need no resolved provider, so they work with your own wallet or backend.

| Method | Returns | Description |
| --- | --- | --- |
| `buildEIP712Message({ chainId, walletAddress, addresses, amount, decimals, nonce? })` | `Promise<RainEIP712Message>` | The admin withdrawal typed data. `message` is the JSON to sign; `salt` is a fresh 32-byte `Uint8Array` (`saltHex` for hex). Omitting `nonce` reads the collateral's current `adminNonce()`. |
| `buildWithdrawTransactionData({ addresses, amount, decimals, walletSignature, walletSalt, executorSignature })` | `string` | ABI-encoded `withdrawAsset` calldata for the collateral controller. Pure encoding, no RPC. |
| `buildTransactionParameters({ walletAddress, contractAddress, transactionData })` | `RainTransactionParameters` | `{ from, to, data, value: "0x0" }`, ready for any EVM wallet. |
| `getLatestNonce(chainId, proxyAddress)` | `Promise<bigint>` | The collateral's current admin nonce. |
| `isCollateralAdmin({ chainId, proxyAddress, walletAddress })` | `Promise<boolean \| null>` | Whether the wallet is an admin of this collateral contract; `null` when the chain can't answer. A withdrawal proceeds on `null`. A non-zero Auth Pull approval needs `true`. |

## RainSdkBuilder

| Method | Description |
| --- | --- |
| `rpcEndpoints(endpoints)` | Required. A `{ [chainId]: url }` map or a `NetworkConfig[]`. |
| `register(descriptor)` | Adds a provider. A later `register` with the same id replaces the earlier one, and `build()` closes the replaced descriptor. |
| `registerTokens(tokens)` | Tokens to know up front; validated at `build()`. |
| `authPullConfig(config)` | Enables Auth Pull: `RainAuthPullConfig.sandbox()`, `.production()` or `.custom(tokenAddresses)`. |
| `logger(sink)` | A `{ debug, info, warn, error }` sink; `consoleLogSink` writes to the console. Silent by default. Logs carry ids, codes and counts, never contacts, codes, keys, signatures or tokens. |
| `build()` | `Promise<RainSdk>`. Throws `InvalidConfig` when there is no RPC endpoint, an endpoint isn't an `https` URL (`http` is allowed on loopback only), a token fails validation, or both `rain` and `turnkey` are registered. |

## RainClient

The wallet-bound client from `rain.provider(id)` or `rain.first(…)`. Every call runs against the one
provider it was resolved for; there is no active provider to swap.

### Properties

| Member | Type | Description |
| --- | --- | --- |
| `providerId` | `ProviderId` | The provider this client is bound to. |
| `capabilities` | `ReadonlySet<Capability>` | The provider's capabilities. |
| `authPullChainIds` | `ReadonlySet<number>` | Same as `RainSdk.authPullChainIds`. |
| `isInitialized` | `boolean` | Always `true`; a client only exists once its provider resolved. |

### Withdrawals

`WithdrawCollateralOptions` is `{ chainId, addresses: RainWithdrawAddresses, amount, decimals, adminSignature: RainAdminSignature, nonce? }`.

| Method | Returns | Description |
| --- | --- | --- |
| `withdrawCollateral(options)` | `Promise<string>` | Signs the admin EIP-712 message through the provider, submits the withdrawal, and returns the transaction hash (EVM) or signature (Solana). On Solana, `proxyAddress` is the collateral account, `tokenAddress` the SPL mint, `controllerAddress` is unused, and `depositAddress` is required. |
| `prepareWithdrawal(options)` | `Promise<RainPreparedWithdrawal>` | Builds and signs without broadcasting: `{ type: "evm", parameters }` or `{ type: "solana", transfer }`. Never gated on broadcast support, so it is the self-broadcast path on chains the provider can't send on. |
| `estimateWithdrawalFee(options \| { chainId, prepared })` | `Promise<string>` | EVM only. Given withdrawal options it builds (and therefore signs) a withdrawal; given a prepared withdrawal it quotes it with no prompt. Quotes the real on-chain cost even when the provider sponsors gas. |
| `estimateGas({ chainId, from, to, data })` | `Promise<string>` | The fee for an arbitrary EVM call. |

`RainWithdrawAddresses` is `{ proxyAddress, controllerAddress, tokenAddress, recipientAddress, depositAddress? }`.
`RainAdminSignature` is `{ salt, signature, expiresAt }` exactly as the Rain API returns it: `salt`
is base64 of 32 bytes; `signature` is `0x` hex of 65 bytes on EVM and base64 of 64 bytes on Solana;
`expiresAt` is Unix seconds or ISO-8601.

### Wallet and balances

| Method | Returns | Description |
| --- | --- | --- |
| `getWalletAddress(chainId?)` | `Promise<string>` | The EVM address; for a Solana chain id, the Solana account. |
| `getBalance(chainId, token)` | `Promise<Balance>` | One balance. `token` is `Token.native` or `Token.contract(address)`. |
| `getTokenBalances(chainId)` | `Promise<Balance[]>` | Every non-zero balance on the chain; native is always included. |
| `getAllBalances()` | `Promise<Balance[]>` | Every configured chain in parallel. A failing chain contributes nothing; an expired session throws. |
| `generateAddressQRCode(options?)` | `Promise<Blob \| string>` | `{ address?, dimension? = 256, format? = "png", backgroundColor?, foregroundColor? }`. `"png"` returns a `Blob`; `"dataUrl"` and `"svg"` return a string. Omit `address` for the wallet's own. |

`Balance` carries `token`, `chainId`, `rawAmount: bigint` (exact), `decimals`, `symbol?`, `name?`,
and the derived `decimalAmount` and `formatted` strings.

### Sends and history

| Method | Returns | Description |
| --- | --- | --- |
| `sendNative({ chainId, to, amount })` | `Promise<RainTokenTransferResult>` | Native ETH, SOL, etc. `{ transactionHash }`. |
| `sendToken({ chainId, contractAddress, to, amount, decimals? })` | `Promise<RainTokenTransferResult>` | ERC-20 or SPL. Omit `decimals` to resolve them. On Solana the mint's on-chain decimals always apply. |
| `getTransactions({ chainId, limit?, offset?, order? })` | `Promise<RainTransaction[]>` | History for this wallet. `order` is `"asc"` or `"desc"`. What a provider can list differs; see [Platform parity](PARITY.md). |

### Auth Pull

See [Auth Pull](AUTH_PULL.md) for the flow, failure modes and environment rules.

| Method | Returns | Description |
| --- | --- | --- |
| `getTokenAllowance({ chainId, contractAddress, spender, owner? })` | `Promise<RainTokenAllowance>` | The current allowance. Omit `owner` to read this wallet's. |
| `estimateApprovalFee({ chainId, contractAddress, spender, amount? })` | `Promise<string>` | Prices the approval; nothing is sent. A non-zero amount needs the same admin check as the approval (`RAIN_407` otherwise). |
| `approveTokenAllowance({ chainId, contractAddress, spender, amount? })` | `Promise<RainTokenApprovalResult>` | `spender` is the user's collateral contract. A non-zero amount needs the wallet to be its admin (`RAIN_407` otherwise). Omit `amount` for unlimited; `"0"` revokes. `{ transactionHash }`. |
| `confirmTokenAllowance({ transactionHash, chainId, contractAddress, spender, amount?, owner? })` | `Promise<RainTokenAllowance>` | Waits up to 60 s for a successful receipt, then reads the allowance at that block. Throws `TransactionPending` (`RAIN_302`) when the window lapses: confirm again, never re-approve. |

`RainTokenAllowance` carries `chainId`, `tokenAddress`, `owner`, `spender`, `rawAmount: bigint`,
`decimals`, `decimalAmount`, `formatted`, `isUnlimited`, `isZero` and `covers(amount)`.
`RainTokenAllowance.UNLIMITED_RAW_AMOUNT` is `2^256 − 1`.

### Other

| Method | Description |
| --- | --- |
| `registerTokens(tokens)` | Same as `RainSdk.registerTokens`. |
| `reset()` | Clears client-held state. Prefer `RainSdk.reset()`. |

## Providers

Each descriptor is registered with `RainSdkBuilder.register` and resolved with
`rain.provider(ProviderId.<id>)`.

### RainProvider (`@rainxyz/wallet`)

`new RainProvider(config)`, where `RainWalletConfig` is
`{ environment? = production, authTokenProvider, passkeyDomain?, sponsorGas? = true, sessionPolicy?, onSessionExpired? }`.
`environment` is `RainWalletEnvironment.sandbox` (`api-dev.rain.xyz`) or `.production`
(`api.rain.xyz`); each fixes both the Rain API host and the wallet backend organization.
`authTokenProvider(contact)` returns a wallet auth token your
backend minted with its Api-Key through `POST /v1/issuing/embedded-wallets/auth-tokens`, bound to
`contact` (`null` for a passkey signup); the SDK asks again once when Rain rejects a token. Id
`rain`; capabilities `export`, `multiChain`, and `gasSponsorship` while `sponsorGas` is on.

| Member | Description |
| --- | --- |
| `awaitSessionRestore({ timeoutMs? })` | Resolves once the stored session has been read. Call before `hasActiveSession()`. |
| `hasActiveSession()` | `true` when a session with more than 30 s left is loaded. |
| `authState` / `currentAuthState()` | `"loading" \| "authenticated" \| "unauthenticated"`. Exhaustive. |
| `sessionState` / `currentSessionState()` | `{ status: "loading" \| "active" \| "expired" \| "unauthenticated" }`, with `expiresAtEpochSeconds` when active. Exhaustive. |
| `sendLoginCode(contact)` | `{ email }` or `{ phone }` (E.164). Emails are trimmed and lowercased. Login or signup, whichever applies. |
| `confirmLoginCode(code)` | Returns `{ type: "signedIn" }`, or `{ type: "secondCodeRequired", contact }` when the account needs a code on its other contact too (`contact` is `{ type: "email" \| "phone", masked }`). A wrong code throws `InvalidLoginCode` (`RAIN_203`) and leaves the attempt open. |
| `sendSecondLoginCode()` / `confirmSecondLoginCode(code)` | Sends the second code (call again to resend; each send restarts its 5-minute window) and completes the login with it. A wrong code throws `RAIN_203` and keeps the attempt; any other refusal, including a rejected token, ends it, so start again with `sendLoginCode`. `InvalidConfig` when no second code is pending. |
| `loginWithPasskey()` / `signUpWithPasskey()` / `addPasskey()` | WebAuthn. Call directly from a click handler. Login and signup refuse over a live session (`InvalidConfig`). Without `passkeyDomain`, or on a page outside it, they throw `InvalidConfig`. Signup prompts once to create the passkey, or twice when the first login falls back to it. |
| `sendContactVerificationCode(contact)` / `confirmContactVerification(code)` | Attach a verified email or phone to a passkey account, so it becomes a login method. |
| `refreshSession()` | Refreshes now; `TokenExpired` when it can't. |
| `logout()` | Ends the session in every tab. |
| `exportRecoveryPhrase({ container })` / `exportPrivateKey(account, { container })` | Mounts Turnkey's export frame in `container`. The value is decrypted and shown inside the frame; your page never sees it. Returns `{ close() }`. |
| `exportRecoveryPhraseValue()` / `exportPrivateKeyValue(account)` | The value as a string: a 12-word phrase; Ethereum `0x` + 64 hex; Solana plain Base58 of the 64-byte keypair. Unsafe on the web: any script on the page can read it. |
| `close()` | Terminal. Auth and export throw `InvalidConfig` afterwards. |

### TurnkeyProvider (`@rainxyz/turnkey`)

`new TurnkeyProvider({ client, walletAddress?, sponsorGas? = true, sessionPolicy?, onSessionExpired?, exportFrameUrl? })`, where `exportFrameUrl` must be `https`.
Id `turnkey`; capabilities `export`, `multiChain`, plus `gasSponsorship` while `sponsorGas` is on.
Members: `sessionState`, `currentSessionState()`, `refreshSession()`, the four export methods
above, and `close()`. Details in [Turnkey support](TURNKEY_SUPPORT.md).

### PortalProvider (`@rainxyz/portal`)

`new PortalProvider({ sessionToken, chainId?, host?, autoApprove? = true, sessionPolicy?, onSessionTokenNeeded?, onSessionExpired? }, { onPortalCreated? })`.
Id `portal`; capabilities `export`, `recovery`; EVM only.

| Member | Description |
| --- | --- |
| `sessionState` / `currentSessionState()` | `"unknown" \| "active" \| "refreshing" \| "expired"`. |
| `refreshSession()` | Mints a token through `onSessionTokenNeeded` and rebuilds the Portal client; `TokenExpired` on failure. |
| `updateSessionToken(token)` | Installs a token you minted yourself. |
| `close()` | Stops the session hooks: `onSessionExpired` no longer fires and `sessionState` no longer returns to `active`. Calls still work. |

### PrivyProvider (`@rainxyz/privy`)

`new PrivyProvider({ ethereumWallet, solanaWallet?, walletAddress?, sessionPolicy?, onSessionExpired? })`.
Id `privy`; capabilities `export`, `recovery`, `multiChain`. `ethereumWallet` is a Privy connected
wallet (`address`, `getEthereumProvider()`, `switchChain()`); `solanaWallet` is a Privy Solana
wallet (`address`, `signTransaction()`).

| Member | Description |
| --- | --- |
| `sessionState` / `currentSessionState()` | `"loading" \| "active" \| "unauthenticated"`. |
| `refreshSession()` | Probes the wallet (`eth_accounts`); `TokenExpired` when it no longer answers. |
| `close()` | Stops the session hooks: `onSessionExpired` no longer fires and `sessionState` no longer returns to `active`. Calls still work. |

## Session policy

`sessionPolicy` takes a `SessionPolicyOptions`; omitted fields use `SessionPolicy.defaults`. Values
out of range throw `InvalidConfig` from the constructor.

| Field | Default | Description |
| --- | --- | --- |
| `refreshBufferSeconds` | `60` | Refresh when fewer seconds than this remain. |
| `autoRefresh` | `true` | Let Rain refresh the session itself. |
| `refreshExpirationSeconds` | `null` | Lifetime of a refreshed session; `null` is the backend default (900 s). |
| `maxTransientRetries` | `2` | Backoff retries for idempotent reads on 5xx, 429 and network failures. |
| `initialRetryDelayMs` | `500` | First backoff delay. |
| `maxRetryDelayMs` | `4000` | Backoff cap; must be at least `initialRetryDelayMs`. |

Portal accepts `autoRefresh` and the three retry fields; Privy accepts the three retry fields.

## React (`@rainxyz/react`)

| Export | Description |
| --- | --- |
| `<RainSdkProvider sdk={rain}>` | Puts a built `RainSdk` in context. |
| `useRainSdk()` | The `RainSdk` in context. Throws `InvalidConfig` outside a provider. |
| `useRainClient(providerId)` | `{ status: "loading" }`, `{ status: "ready", client }` or `{ status: "error", error }`. `loading` during server rendering. |
| `useRainWalletAuth(provider)` | `state` (the provider's auth state) plus its login actions, bound to it. |
| `useSessionState(provider)` | The provider's session state, re-rendering on change. Works with every Rain descriptor. |
| `useAuthPullChains()` | `rain.authPullChainIds` for the SDK in context. |

## Capabilities

| Capability | Meaning |
| --- | --- |
| `export` | The provider can export keys. |
| `recovery` | The vendor offers wallet recovery. |
| `multiChain` | EVM and Solana from one wallet. |
| `gasSponsorship` | Sends on the provider's broadcast chains are fee-sponsored. |
| `biometricGate` | Signing is gated by a platform biometric. No web provider advertises it. |

## Errors

Every error is a `RainError` with `code`, `kind` and a message formatted
`RainSDK Error [CODE]: message`. Branch on `code` or `kind`, never the message. Check with
`isRainError(error)`, which works across duplicate package copies; `error.matches(other)` compares
kinds and ignores payloads. `RainError.from(anything)` wraps an unknown error.

| Code | Kinds (`RainError.*` class) | Meaning |
| --- | --- | --- |
| `RAIN_101` | `sdkNotInitialized` | The SDK was closed. |
| `RAIN_102` | `invalidConfig`, `providerNotRegistered`, `tokenNotFound`, `invalidRecipient` | Bad configuration or input, rejected before any wallet prompt. |
| `RAIN_103` | `invalidRpcUrl` | A JSON-RPC call was made against a malformed URL. |
| `RAIN_104` | `chainNotSupported` | The provider can't broadcast on this chain (`chainId`, `details`). |
| `RAIN_201` | `tokenExpired` | The session is gone; log in again. |
| `RAIN_202` | `unauthorized` | The vendor refused the request (HTTP 403). |
| `RAIN_203` | `invalidLoginCode` | A wrong, expired or used login code. |
| `RAIN_301` | `networkError` | A network failure. |
| `RAIN_302` | `transactionPending` | Submitted but not confirmed in time; `statusId` identifies it. Don't resend. |
| `RAIN_305` | `transactionOutcomeUnknown` | The provider may have accepted a send before its answer was lost. It may still land, so check history or the balance before sending again. |
| `RAIN_401` | `userRejected` | The user declined the prompt. |
| `RAIN_402` | `insufficientFunds`, `insufficientTokenBalance`, `tokenAccountNotFound` | Not enough native gas or tokens. |
| `RAIN_403` | `transactionSimulationFailed` | The preflight simulation reverted. |
| `RAIN_404` | `walletUnavailable` | The provider has no wallet for this request. |
| `RAIN_405` | `withdrawalRevertedByNetwork` | The withdrawal reverted on chain. |
| `RAIN_406` | `invalidAmount` | Negative, too precise, out of range, or not a string. |
| `RAIN_407` | `walletNotAuthorized` | The wallet isn't an admin of the collateral contract. Checked before a withdrawal or a non-zero Auth Pull approval is signed. |
| `RAIN_501` | `providerError` | The wallet provider failed for its own reasons. |
| `RAIN_502` | `internalError` | An SDK invariant broke. |

```ts
import { isRainError, RainErrorCode } from "@rainxyz/core";

try {
  await client.withdrawCollateral(options);
} catch (error) {
  if (!isRainError(error)) throw error;
  switch (error.code) {
    case RainErrorCode.tokenExpired:
      return showLogin();
    case RainErrorCode.userRejected:
      return;
    case RainErrorCode.transactionPending:
      return showPending();
    case RainErrorCode.transactionOutcomeUnknown:
      return showCheckHistoryFirst();
    default:
      return showError(error.message);
  }
}
```
