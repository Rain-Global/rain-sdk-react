# Turnkey support

The web SDK supports [Turnkey](https://turnkey.com) as a wallet provider, alongside the Portal and
Privy adapters. Turnkey ships as `TurnkeyProvider` in its own package, `@rainxyz/turnkey`.
Authentication is bring-your-own: your app authenticates with Turnkey's web SDK
([`@turnkey/core`](https://docs.turnkey.com/sdks/typescript-frontend)) using passkeys, OTP, OAuth
or an auth proxy, and hands Rain the authenticated `TurnkeyClient` through
`TurnkeyProvider({ client })`. SDK-owned login (email and SMS codes, passkeys) ships only through
the Rain-branded `RainProvider` in `@rainxyz/wallet`.

## Requirements

- `@turnkey/core` 2.12.1 or later, installed by your app (a peer dependency).
- A `TurnkeyClient` that has finished `init()` and holds an authenticated session before it is
  handed to Rain.
- The browsers in the [README](../README.md#requirements). The session key lives in IndexedDB under
  a non-extractable WebCrypto key, Turnkey's default web storage.

## Adding the dependency

```bash
pnpm add @rainxyz/turnkey @turnkey/core
```

`@rainxyz/turnkey` re-exports `@rainxyz/core`, so one import gives you the whole SDK. Turnkey's
React wallet kit also exports a component named `TurnkeyProvider`; import Rain's under an alias:

```ts
import { TurnkeyProvider as RainTurnkey } from "@rainxyz/turnkey";
```

## Architectural split

Rain's public Turnkey surface is one boundary: register `new TurnkeyProvider({ client })` with the
builder, then resolve `rain.provider(ProviderId.turnkey)`. Everything before that (client setup,
OTP, passkey or OAuth login, sub-organization and wallet creation) is your code, written against
Turnkey's SDK.

| Layer | Who owns it | Examples |
| --- | --- | --- |
| Authentication (before registering) | Your app | `@turnkey/core`: `init()`, `initOtp` / `completeOtp`, passkey login, `createWallet` |
| Hand-off | The boundary | `RainSdk.builder().register(new RainTurnkey({ client }))`, then `rain.provider(ProviderId.turnkey)` |
| Wallet operations (after resolving) | Rain SDK | `client.getWalletAddress()`, `getBalance(…)`, `sendNative(…)`, `withdrawCollateral(…)` |

## Reference glue (demo app)

The demo's `example/web/src/sdk/TurnkeyAuthSample.ts` runs a full BYO login: it creates one
`TurnkeyClient` per page, logs in with an email code, creates a wallet holding an Ethereum and a
Solana account, and `RainSession.ts` hands the client to Rain:

```ts
import { TurnkeyClient } from "@turnkey/core";
import { ProviderId, RainSdk, TurnkeyProvider as RainTurnkey } from "@rainxyz/turnkey";

const turnkey = new TurnkeyClient({ organizationId, authProxyConfigId });
await turnkey.init();
// …log in…

const rain = await RainSdk.builder()
  .rpcEndpoints({ 84532: "https://sepolia.base.org", 901: "https://api.devnet.solana.com" })
  .register(new RainTurnkey({ client: turnkey }))
  .build();
const client = await rain.provider(ProviderId.turnkey);
```

Resolving the provider reads the session's wallets and throws `WalletUnavailable` (`RAIN_404`) when
there is no Ethereum account, so an unusable client fails at `rain.provider(…)` rather than on the
first business call. `walletAddress` overrides which Ethereum account is used.

### Host contract for the client

Finish authentication before handing the client to Rain. Rain reads the session on every call, so a
re-login as another user is picked up (cached addresses are dropped when the organization changes),
but don't log out or switch users while Rain calls are in flight. Create one `TurnkeyClient` per
page and keep it: `@turnkey/core` keeps its session in shared browser storage.

## What Rain uses Turnkey for

| Rain operation | Turnkey call |
| --- | --- |
| `getWalletAddress()` / `getWalletAddress(solanaChainId)` | `fetchWallets` (first Ethereum or Solana account; cached per organization) |
| `getBalance(chainId, Token.native)` | `getWalletAddressBalances` on the chains its balances API covers; `eth_getBalance` over your RPC otherwise |
| `getBalance(chainId, Token.contract(…))` | `balanceOf` over your RPC (EVM); Turnkey balances, then the node (Solana) |
| `getTokenBalances(chainId)` | `getWalletAddressBalances` where covered; Multicall3 over your RPC otherwise; on Solana, node discovery when Turnkey returns no SPL assets |
| `sendNative` / `sendToken` / `withdrawCollateral` / `approveTokenAllowance` (EVM) | `ethSendTransaction`, then `getSendTransactionStatus` polling for the hash |
| The same on Solana | `solSendTransaction`, status polling for the signature, and a `getSignaturesForAddress` fallback |
| EIP-712 signing (withdrawals) | `signRawPayload` (`PAYLOAD_ENCODING_EIP712`, `HASH_FUNCTION_NO_OP`) |
| `getTransactions(…)` | `listEthTransactionHistory` / `listSolTransactionHistory`; `getActivities` when indexed history is unavailable |
| `estimateGas` / `estimateWithdrawalFee` / `estimateApprovalFee` | `eth_estimateGas` and `eth_gasPrice` over your RPC |

The balances API covers Ethereum, Sepolia, Base, Base Sepolia, Polygon and Polygon Amoy, and every
Solana cluster is tried. Other configured chains fall through to Rain's chain reader over your RPC
endpoints.

## Which chains can send

Turnkey's `ethSendTransaction` and `solSendTransaction` are the only send path on this provider,
and they exist only on Turnkey's managed-broadcast networks: Ethereum, Base, Polygon, Arbitrum,
Optimism, BNB Chain, Monad, Tempo and Robinhood Chain (each with its testnet), plus Solana mainnet
and devnet. The full list is `TurnkeyBroadcastChains` and follows
[Turnkey's broadcasting docs](https://docs.turnkey.com/features/transaction-management/broadcasting).

A send on any other chain (Avalanche, Celo, ZKsync, Solana testnet) fails closed with
`ChainNotSupported` (`RAIN_104`) **before** any contract read or signing prompt: `sendNative`,
`sendToken`, `withdrawCollateral`, `approveTokenAllowance` and raw `sendTransaction` all check the
gate first. Reads and signing aren't gated: balances, history, fee estimates and
`prepareWithdrawal` work on every chain with an RPC endpoint. To withdraw on Avalanche today,
`prepareWithdrawal` and submit the returned parameters through your own RPC.

```ts
TurnkeyBroadcastChains.supportsSend(43114); // false
```

## Gas sponsorship

`sponsorGas` defaults to **true**: every send on a broadcast chain is paid for by Turnkey's Gas
Station, covering transfers, collateral withdrawals, Auth Pull approvals and raw `sendTransaction`
calls. The user needs no native gas token; the cost passes through to you. Fee estimates still
quote the on-chain cost the send would have, so you can show the user what sponsorship saves.

A sponsored EVM send is a minimal payload. Turnkey builds the outer transaction, so the SDK pins no
nonce or gas quote; replay protection is Turnkey's gas-station nonce, fetched per send with
`getNonces`. Solana sends are sponsored too, for the network fee only: rent for a first-time
recipient's token account stays the sender's, so the rent check still runs while the fee check and
dry run are skipped.

Sponsorship must be enabled on your Turnkey organization (an Enterprise feature, in the dashboard).
Where it isn't, Turnkey rejects sponsored sends: pass `sponsorGas: false`, and the wallet pays its
own fees with the SDK's own nonce and gas quoting. With `sponsorGas` on, the provider advertises
`Capability.gasSponsorship`.

Because a sponsored send skips the dry run, a contract rejection surfaces from Turnkey's send status
after signing. A failed status carrying a decoded revert maps to `TransactionSimulationFailed`, so a
withdrawal still reports `WithdrawalRevertedByNetwork` (`RAIN_405`). Other failures are
`ProviderError`.

## Solana notes

Turnkey is a multi-chain provider (`Capability.multiChain`): Solana chain ids
(`RainChain.solanaMainnet` 900, `solanaDevnet` 901, `solanaTestnet` 902) route addresses,
balances, sends, withdrawals and history to the Turnkey Solana account.

- Native SOL and SPL transfers work end to end. Composition and every preflight live in core and
  are shared with the Privy adapter: the recipient is validated as a wallet, the mint's decimals and
  token program (SPL Token or Token-2022) are read on chain, the sender's token account is checked
  for balance, the recipient's account is created in the same transaction when missing (about 0.002
  SOL rent, paid by the sender), SOL for fees is checked, and the transaction is dry-run before
  signing.
- Token-transfer failures have their own error kinds (`tokenNotFound`, `tokenAccountNotFound`,
  `insufficientTokenBalance`, `invalidRecipient`) on existing `RAIN_*` codes, so the code table
  matches native.
- Mints carry no on-chain symbol; `registerTokens` names the ones you want displayed.
- Turnkey hex-decodes the `unsignedTransaction` field even though its type documents base64, so
  Rain sends hex.
- **Collateral withdrawal** works on Solana. Core composes an ed25519-program instruction proving
  Rain's executor signed the withdraw message, followed by the collateral program's withdraw
  instruction, simulates it, and the adapter signs the bytes as-is (re-serializing would invalidate
  the embedded signature). `proxyAddress` is the collateral account and `tokenAddress` the SPL mint;
  only single-signer collateral is supported.

## Key export

`TurnkeyProvider` exports keys on the web; the native BYO Turnkey adapters don't.

```ts
const frame = await provider.exportRecoveryPhrase({ container: element });
// later
frame.close();
```

`exportRecoveryPhrase({ container })` and `exportPrivateKey("ethereum" | "solana", { container })`
mount Turnkey's export frame (`exportFrameUrl`, default `https://export.turnkey.com`) inside your
element. The encrypted bundle is decrypted inside the frame's own origin, so the value is never
rendered in your page. The frame does not protect against a script that can call the provider,
because the methods below return the same secret to any caller.

`exportRecoveryPhraseValue()` and `exportPrivateKeyValue(account)` return the string instead: the
12-word phrase; an Ethereum key as `0x` plus 64 hex characters; a Solana key as plain Base58 of the
64-byte keypair (not Base58Check, which Phantom rejects). These are **unsafe on the web**, because
any script on the page (an XSS payload, a compromised dependency, an extension) can read a returned
string. Use them only to hand the value to your own secure display. The SDK never logs, caches or
persists an exported value.

## Error handling

Turnkey errors are mapped into `RainError` inside the adapter:

| Turnkey error | Rain error |
| --- | --- |
| `SESSION_EXPIRED`, `NO_SESSION_FOUND`, `UNAUTHORIZED`, HTTP 401 / gRPC `UNAUTHENTICATED` | `TokenExpired` (`RAIN_201`) |
| `FORBIDDEN`, HTTP 403 / gRPC `PERMISSION_DENIED` | `Unauthorized` (`RAIN_202`) |
| `INVALID_OTP_CODE`, or a rejected code on `VERIFY_OTP_ERROR` | `InvalidLoginCode` (`RAIN_203`) |
| `NETWORK_ERROR`, `TIMEOUT`, `SERVICE_UNAVAILABLE`, `GATEWAY_TIMEOUT`, HTTP 408 / 503 | `NetworkError` (`RAIN_301`) |
| `USER_CANCELED`, `SELECT_PASSKEY_CANCELLED` (passkey prompt dismissed) | `UserRejected` (`RAIN_401`) |
| `CLIENT_NOT_INITIALIZED`, `CONFIG_NOT_INITIALIZED`, `INVALID_CONFIGURATION`, `MISSING_PARAMS`, `BAD_RESPONSE` | `InternalError` (`RAIN_502`) |
| A send call that failed without a proven refusal, including a passkey prompt dismissed during a send | `TransactionOutcomeUnknown` (`RAIN_305`) |
| A wrapped cause | Unwrapped and mapped by its cause |
| Anything else | `ProviderError` (`RAIN_501`) |

Errors from direct RPC calls (balances, fee estimates) surface as `NetworkError`.

## Session expiry, refresh and retry

Turnkey sessions are short-lived (15 minutes by default) and die silently. Rain hardens every
Turnkey-backed call against this, under `sessionPolicy`:

```ts
new RainTurnkey({
  client,
  sessionPolicy: {
    refreshBufferSeconds: 60, // refresh when fewer than 60 s remain
    autoRefresh: true, // let Rain call Turnkey's refreshSession itself
    refreshExpirationSeconds: null, // lifetime of a refreshed session; null = Turnkey's default
    maxTransientRetries: 2, // backoff retries for 5xx, 429 and network failures on reads
    initialRetryDelayMs: 500,
    maxRetryDelayMs: 4000,
  },
  onSessionExpired: () => {
    // The session died and couldn't be refreshed. Fired once per session death. Send the user to login.
  },
});
```

What every wallet call does:

1. **Expiry check.** The session's expiry is checked before the request. An expired session throws
   `TokenExpired`, or is refreshed first (below), instead of spending a round trip on a certain 401.
2. **Proactive refresh.** With `autoRefresh` on (the default), a session that is expired or inside
   `refreshBufferSeconds` of expiry is refreshed with Turnkey's `refreshSession` first. Refreshes are
   single-flight: concurrent calls share one. A proactive refresh that fails for a non-auth reason
   proceeds on the current session while it is still valid.
3. **Refresh on 401.** A call rejected as unauthenticated is refreshed and retried once, except a
   send. Turnkey submits and polls a send inside one call, so a 401 there may follow an accepted
   submit. The session is still refreshed, but the send ends as `TransactionOutcomeUnknown` and is
   never run again. A second 401 surfaces as `TokenExpired`.
4. **Transient backoff.** Idempotent reads (balances, history, status polls) retry HTTP 5xx, 429, 408
   and network failures with exponential backoff. Sends and signing are never retried on transient
   failures.
5. **Pending, not lost.** A status read that fails while a send is being polled throws
   `TransactionPending` with the status id, never a plain error, so the send isn't repeated.
6. **Re-auth hook.** When the session dies for good, `onSessionExpired` fires once, including with
   no Rain call in flight: with the hook set, resolving the provider starts a monitor that re-reads
   the session every 15 s and when an active session passes its expiry.

With `autoRefresh: false` Rain never touches the session: expired sessions and 401s surface as
`TokenExpired` immediately, and refresh is your job.

### Observing session state

```ts
const provider = new RainTurnkey({ client });

provider.currentSessionState(); // { status: "loading" | "active" | "expired" | "unauthenticated" }

const unsubscribe = provider.sessionState.subscribe((state) => {
  if (state.status === "expired" || state.status === "unauthenticated") showLogin();
});

await provider.refreshSession(); // throws TokenExpired when it can't
```

In React, `useSessionState(provider)` from `@rainxyz/react` does the same. `currentSessionState()` is
the last state Rain saw: `loading` until the session has been read once, which happens on the first
subscription or wallet call. A host that rebuilds the SDK per login should call `provider.close()`
on the provider it discards, so a stale monitor can't fire.

## Registering alongside Portal or Privy

Adapters aren't mutually exclusive. Register several on one builder and resolve each to its own
`RainClient`:

```ts
const rain = await RainSdk.builder()
  .rpcEndpoints(endpoints)
  .register(new PortalProvider({ sessionToken }))
  .register(new RainTurnkey({ client }))
  .build();

const portalClient = await rain.provider(ProviderId.portal);
const turnkeyClient = await rain.provider(ProviderId.turnkey);
```

Each client is bound to its provider for its lifetime. The one exclusion is `RainProvider`: it is
built on Turnkey and shares its browser session storage, so `build()` refuses to register both.

## Web-specific notes

- **Turnkey ships as its own package.** Installing `@rainxyz/core` or another provider never pulls
  `@turnkey/core` into your bundle; a CI rule enforces it.
- **SSR.** Importing `@rainxyz/turnkey` on the server is safe: nothing touches `window`, `indexedDB`
  or `crypto.subtle` at import time. Create the `TurnkeyClient` and the provider in the browser.
- **Export frame origin.** The default frame is Turnkey's hosted page. Set `exportFrameUrl` to serve
  your own copy of Turnkey's open-source frames, over `https`.
