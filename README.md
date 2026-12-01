# Rain SDK for the web

TypeScript SDK for Rain wallets in the browser, with React bindings. It is the web counterpart of
[rain-sdk-ios](https://github.com/Rain-Global/rain-sdk-ios) and
[rain-sdk-android](https://github.com/Rain-Global/rain-sdk-android), with the same architecture,
vocabulary, error codes and cross-platform contracts. Use it to build EIP-712 messages, compose
collateral withdrawals, sign and submit through a registered wallet provider, read balances and
history, approve Auth Pull, and estimate fees, on EVM chains and Solana.

The SDK is **modular** (ports and adapters): a vendor-free `@rainxyz/core` plus one package per
wallet provider. Install only the providers you use; an unselected provider's vendor SDK never
enters your bundle. Every adapter re-exports `@rainxyz/core`, so one import per provider is enough.

| Package            | Contains                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `@rainxyz/core`    | The `WalletProvider` port, capability model, provider registry (`RainSdk`), and all Rain domain logic. No wallet vendor SDK. |
| `@rainxyz/wallet`  | The Rain-branded wallet (`RainProvider`). The backend identity is embedded; the SDK owns login (email or SMS code, passkeys), wallet provisioning and sessions. |
| `@rainxyz/turnkey` | The Turnkey adapter (`TurnkeyProvider`) over a `@turnkey/core` client you authenticate yourself.             |
| `@rainxyz/portal`  | The Portal MPC adapter (`PortalProvider`) over `@portal-hq/web`. EVM only.                                   |
| `@rainxyz/privy`   | The Privy adapter (`PrivyProvider`) over your Privy embedded wallets: EIP-1193 for EVM, Privy's signer for Solana. |
| `@rainxyz/react`   | Headless React bindings: `RainSdkProvider` plus hooks.                                                       |

## Features

- **Rain wallet.** Register a `RainProvider` with a Rain environment and a callback that fetches
  wallet auth tokens from your backend. The SDK runs login codes over email or SMS (`sendLoginCode` / `confirmLoginCode`) and passkeys (`loginWithPasskey` /
  `signUpWithPasskey` / `addPasskey`), provisions one wallet with an Ethereum and a Solana account
  on first login, keeps the session in sync across tabs, and exports keys inside an isolated frame.
- **Turnkey, Portal and Privy.** Authenticate with the vendor's own web SDK, then hand Rain the
  authenticated client or wallet objects. Rain handles sessions, signing and multi-chain routing.
- **Pluggable providers.** Bring your own `WalletProvider` behind a `ProviderDescriptor`, and
  resolve providers by id or by `Capability`.
- **Wallet-agnostic building.** EIP-712 messages and withdraw calldata are available straight off
  `RainSdk`, with no provider resolved, for your own wallet or backend.
- **Collateral withdrawal**, end to end on EVM and Solana: build, sign through the provider, submit,
  and return the transaction hash. `prepareWithdrawal` returns unsigned parameters instead.
- **Balances, history, sends and QR codes** on the same `RainClient` methods for EVM and Solana.
- **Auth Pull approvals.** Approve the user's collateral contract to spend their USDC, read the allowance
  back, confirm it on chain, and estimate the approval fee. See [Auth Pull](docs/AUTH_PULL.md).
- **Gas sponsorship** on Turnkey and the Rain wallet: sends on Turnkey's broadcast chains are paid
  for by Turnkey's Gas Station.
- **Exact money.** Amounts are decimal strings (`"1.5"`) and base units are `bigint`. Conversion
  rejects an amount finer than the token's scale instead of truncating it, and a `number` amount is
  rejected.
- **SSR-safe.** Nothing touches `window`, `document`, `indexedDB` or `crypto.subtle` at import
  time, so every entry point imports inside Next.js App Router server modules.

## Installation

```bash
pnpm add @rainxyz/wallet            # the Rain wallet
pnpm add @rainxyz/turnkey @turnkey/core
pnpm add @rainxyz/portal @portal-hq/web
pnpm add @rainxyz/privy             # plus @privy-io/react-auth in your app
pnpm add @rainxyz/core              # building only, or your own WalletProvider
pnpm add @rainxyz/react             # React bindings, alongside one of the above
```

npm and yarn work the same way. The packages are on the `beta` dist-tag until GA, so pin
`5.0.0-beta.2` or install with `@beta`.

`@rainxyz/core` comes with every adapter, and each adapter re-exports it, so the adapter import
alone gives you `RainSdk`, `RainClient`, the models and the errors.

Rain's descriptor names match native, and two of them collide with vendor React components: Privy's
context component is also `PrivyProvider`, and Turnkey's wallet kit exports a `TurnkeyProvider`.
Import Rain's under an alias:

```ts
import { PrivyProvider as RainPrivy } from "@rainxyz/privy";
import { TurnkeyProvider as RainTurnkey } from "@rainxyz/turnkey";
```

## Requirements

- ES modules only (no CommonJS build), targeting ES2022.
- Browsers: the last two versions of Chrome, Edge and Firefox, and Safari 16.4 or later (WebAuthn,
  IndexedDB, WebCrypto P-256, `BigInt`, `BroadcastChannel`, Web Locks).
- Node 22.12 or later for server-side imports and builds.
- TypeScript with `moduleResolution` set to `bundler`, `node16` or `nodenext`.
- `@rainxyz/react`: React 18.2 or 19.

## Compatibility

Rain treats the beta as a real release, so an app built on `5.0.0-beta.2` should keep building on
later betas:

- Rain avoids breaking changes. When one can't be avoided, the [CHANGELOG](CHANGELOG.md) lists it as
  a **Breaking:** entry with a migration note.
- A deprecated API stays for at least one release before it is removed.
- `RAIN_xxx` error codes keep their meaning. Message text may change, so branch on `error.code` or
  the error class, never on the message.
- Unions and `as const` objects may gain members in a minor release, unless their docs say they are
  exhaustive (the Rain wallet's session and auth states). Give any other `switch` over them a
  `default` branch.
- Anything tagged `@experimental` may change in any release. Rain may add members to the
  `WalletProvider`, `ProviderDescriptor` and `RainClient` interfaces, so implementing them yourself
  opts in to that.
- `@rainxyz/core/adapter`, `@rainxyz/turnkey/internal` and anything tagged `@internal` are shared
  between Rain's own packages. They carry no compatibility guarantee.

From `5.0.0` on, nothing outside these markers breaks before `6.0.0`.

## Usage

### 1. Rain wallet

`RainProvider` takes no wallet ids: Rain's backend identity is embedded. It does need wallet auth
tokens. Before it sends a login or verification code, or signs up with a passkey, the SDK calls
your `authTokenProvider`; your
backend mints a token with its Api-Key through `POST /v1/issuing/embedded-wallets/auth-tokens` and
returns it. Each token lasts 10 minutes and is bound to the contact the SDK passes in (`null` for a
passkey signup). Your Api-Key never reaches the browser. Restore a session first, then log in only
when there isn't one.

```ts
import { ProviderId, RainProvider, RainSdk, RainWalletEnvironment } from "@rainxyz/wallet";

const wallet = new RainProvider({
  environment: RainWalletEnvironment.production, // the default; or .sandbox
  authTokenProvider: async (contact) => {
    const response = await fetch("/api/rain-wallet-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contact }), // your backend checks this is the signed-in user's contact
    });
    return (await response.json()).token;
  },
  passkeyDomain: "passkeys.example.com", // this page's host or a parent of it; omit to turn passkeys off
});

await wallet.awaitSessionRestore();
if (!wallet.hasActiveSession()) {
  await wallet.sendLoginCode({ email: "user@example.com" }); // or { phone: "+15555550100" }
  const outcome = await wallet.confirmLoginCode(code);
  if (outcome.type === "secondCodeRequired") {
    await wallet.sendSecondLoginCode(); // to outcome.contact.masked; call again to resend
    await wallet.confirmSecondLoginCode(secondCode);
  }
}

const rain = await RainSdk.builder()
  .rpcEndpoints({ 8453: "https://mainnet.base.org" })
  .register(wallet)
  .build();
const client = await rain.provider(ProviderId.rain);
```

Call `loginWithPasskey()`, `signUpWithPasskey()` and `addPasskey()` directly from a click handler:
Safari only allows WebAuthn inside a user gesture. `passkeyDomain` must be the page's hostname or a
parent of it. Use a domain you keep for passkeys (for example `passkeys.example.com`, with the login
page served from it or a subdomain of it), not your whole site's domain, because every page under the
passkey domain can ask for the passkey. Use the same domain in your mobile apps and the same passkeys
work on web and mobile. On `http://localhost`, `passkeyDomain: "localhost"` works with no hosting. A
passkey signup asks for the passkey once, or twice when the first login falls back to it.

Sessions persist in IndexedDB under a non-extractable WebCrypto key and are shared by every tab of
the origin: logging in or out in one tab flips `authState` in all of them. `RainProvider` and
`TurnkeyProvider` can't be registered on the same SDK.

### 2. Turnkey (bring your own auth)

Authenticate with `@turnkey/core` yourself (passkeys, OTP, OAuth or an auth proxy), then hand Rain
the client:

```ts
import { TurnkeyClient } from "@turnkey/core";
import { ProviderId, RainSdk, TurnkeyProvider as RainTurnkey } from "@rainxyz/turnkey";

const turnkey = new TurnkeyClient({ organizationId, authProxyConfigId });
await turnkey.init();
// …log the user in with Turnkey's SDK…

const rain = await RainSdk.builder()
  .rpcEndpoints({ 8453: "https://mainnet.base.org" })
  .register(new RainTurnkey({ client: turnkey }))
  .build();
const client = await rain.provider(ProviderId.turnkey);
```

See [Turnkey support](docs/TURNKEY_SUPPORT.md) for the chains that can send, gas sponsorship,
sessions and key export.

### 3. Portal

```ts
import { PortalProvider, ProviderId, RainSdk } from "@rainxyz/portal";

const rain = await RainSdk.builder()
  .rpcEndpoints({ 84532: "https://sepolia.base.org" })
  .register(new PortalProvider({ sessionToken }, { onPortalCreated: (portal) => keep(portal) }))
  .build();
const client = await rain.provider(ProviderId.portal);
```

Portal is EVM only. `onSessionTokenNeeded` lets the adapter fetch a fresh token from your backend
when Portal rejects the current one, and `updateSessionToken(token)` swaps it in yourself.

### 4. Privy

Privy's React SDK owns login and the embedded wallets. Pass Rain the wallet objects its hooks
return:

```tsx
import { useWallets } from "@privy-io/react-auth";
import { useWallets as useSolanaWallets } from "@privy-io/react-auth/solana";
import { ProviderId, RainSdk, PrivyProvider as RainPrivy } from "@rainxyz/privy";

const { wallets } = useWallets();
const { wallets: solanaWallets } = useSolanaWallets();
const ethereumWallet = wallets.find((w) => w.walletClientType === "privy");

const rain = await RainSdk.builder()
  .rpcEndpoints(rpcEndpoints)
  .register(new RainPrivy({ ethereumWallet, solanaWallet: solanaWallets[0] }))
  .build();
const client = await rain.provider(ProviderId.privy);
```

Sends go through Privy's wallets; balance and fee reads use your RPC endpoints.

### 5. Bring your own provider, or resolve by capability

The registry is built for several providers at once; a single-provider app is the `N = 1` case.
Register your own `WalletProvider` behind a `ProviderDescriptor`, then resolve by id or by
capability:

```ts
import { Capability } from "@rainxyz/core";

const exporter = await rain.first((descriptor) => descriptor.capabilities.has(Capability.export));
```

### 6. Wallet-agnostic building

```ts
const message = await rain.buildEIP712Message({
  chainId: 8453,
  walletAddress: "0x…",
  addresses,
  amount: "100",
  decimals: 6,
});
// message.message is the typed-data JSON; message.salt is a Uint8Array (saltHex for hex)
```

### 7. Wallet address and balances

```ts
import { RainChain, Token } from "@rainxyz/core";

const address = await client.getWalletAddress();
const solanaAddress = await client.getWalletAddress(RainChain.solanaDevnet);

const eth = await client.getBalance(8453, Token.native);
const usdc = await client.getBalance(8453, Token.contract("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"));
usdc.formatted; // "1.5"
usdc.rawAmount; // 1500000n, exact

const onChain = await client.getTokenBalances(8453); // every non-zero balance, native included
const everywhere = await client.getAllBalances(); // every configured chain
```

Well-known tokens are built in. Register others up front so the SDK skips the on-chain
`decimals()` / `symbol()` lookup:

```ts
RainSdk.builder().registerTokens([
  { chainId: 8453, address: "0x…", symbol: "FOO", decimals: 18, name: "Foo Token" },
]);
```

Unregistered tokens are resolved on chain once and cached. A registration for a token the SDK
already ships is ignored, so a wrong `decimals` can't rescale a known token.

### 8. Send tokens

```ts
const native = await client.sendNative({ chainId: 8453, to: "0x…", amount: "0.01" });
const erc20 = await client.sendToken({ chainId: 8453, contractAddress: "0x…", to: "0x…", amount: "100" });
native.transactionHash;
```

### 9. Rain API: collateral contract and admin signature (your backend)

The SDK does not call the Rain issuing API. A withdrawal needs two things from Rain, the user's
collateral contract and Rain's admin withdrawal signature, and your backend fetches both so the
program Api-Key never ships to a browser:

- `GET /v1/issuing/users/{userId}/contracts` returns `proxyAddress`, `controllerAddress`,
  `depositAddress` and `tokens[]`, which become a `RainWithdrawAddresses`.
- `GET /v1/issuing/users/{userId}/signatures/withdrawals?chainId=&token=&amount=&adminAddress=&recipientAddress=&isAmountNative=`
  returns `signature.salt`, `signature.data` and `expiresAt`, which become a `RainAdminSignature`.
  While Rain prepares the signature the response carries `status != "ready"` and a `retryAfter`;
  poll.

The contracts response has no token name, symbol or decimals. Resolve them with
`await rain.tokenMetadata(chainId, address)`, which returns `null` when decimals can't be
established and never guesses.

> **Never put a Rain API key in a client app.** The demo calls the Rain API from the browser with a
> key typed into the UI, for demo purposes only. In production, call the Rain API from your backend.

### 10. Withdraw collateral

```ts
const txHash = await client.withdrawCollateral({
  chainId: 8453,
  addresses: {
    proxyAddress: contract.proxyAddress,
    controllerAddress: contract.controllerAddress,
    tokenAddress: contract.tokens[0].address,
    recipientAddress: "0x…",
  },
  amount: "100",
  decimals: 6,
  adminSignature: { salt: sig.salt, signature: sig.data, expiresAt: sig.expiresAt },
  // nonce: omit to read the latest on chain
});

const fee = await client.estimateWithdrawalFee(sameOptions); // native-token amount, e.g. "0.00021"
const prepared = await client.prepareWithdrawal(sameOptions); // { type: "evm" | "solana", … }, not sent
```

`prepareWithdrawal` only signs, so it works on every chain, including chains the provider can't
broadcast on. Submit the result through your own RPC.

### 11. Solana

Solana uses the same `RainClient` methods; the SDK routes on the chain id. `RainChain.solanaMainnet`
(900), `solanaDevnet` (901) and `solanaTestnet` (902) are Rain's routing ids, not Solana chain ids.
Register a Solana RPC URL against them like any other chain.

```ts
const chainId = RainChain.solanaDevnet;
await client.getBalance(chainId, Token.native);
await client.getTokenBalances(chainId);
await client.sendNative({ chainId, to: recipient, amount: "0.01" });
await client.sendToken({ chainId, contractAddress: mint, to: recipient, amount: "1.5" });
```

`withdrawCollateral` works unchanged, with `proxyAddress` as the collateral account and
`tokenAddress` as the SPL mint (`controllerAddress` is unused, `depositAddress` is required). There,
`decimals` scales the amount
and isn't checked against the mint, so pass the mint's real decimals. `sendToken` reads the mint's
decimals from the chain instead. Portal has no Solana account.

### 12. Transaction history

```ts
const txs = await client.getTransactions({ chainId: 8453, limit: 20, offset: 0, order: "desc" });
```

### 13. Auth Pull: approve the collateral contract

```ts
import { RainAuthPullConfig, RainChain } from "@rainxyz/core";

const rain = await RainSdk.builder()
  .rpcEndpoints(rpcEndpoints)
  .authPullConfig(RainAuthPullConfig.sandbox())
  .register(provider)
  .build();
const client = await rain.provider(provider.id);

const options = { chainId: RainChain.baseSepolia, contractAddress: usdc, spender: contract.proxyAddress };
const allowance = await client.getTokenAllowance(options);
if (!allowance.covers("50")) {
  const { transactionHash } = await client.approveTokenAllowance(options); // unlimited by default
  await client.confirmTokenAllowance({ ...options, transactionHash });
}
```

Gate your UI on `rain.authPullChainIds` (also on `RainClient`, and `useAuthPullChains()` in React).
Full guide: [Auth Pull](docs/AUTH_PULL.md).

### 14. QR codes

```ts
const png = await client.generateAddressQRCode(); // Blob, the wallet's own address, 256 px
const dataUrl = await client.generateAddressQRCode({ format: "dataUrl", dimension: 320 });
const svg = await client.generateAddressQRCode({ address: depositAddress, format: "svg" });
```

### 15. Errors

Every failure is a `RainError` with a stable `code`. Use `isRainError` rather than `instanceof`,
which breaks when a bundle holds two copies of the package:

```ts
import { isRainError, RainErrorCode } from "@rainxyz/core";

try {
  await client.sendNative(options);
} catch (error) {
  if (isRainError(error) && error.code === RainErrorCode.chainNotSupported) {
    // RAIN_104: this provider can't broadcast on that chain
  }
}
```

The full table is in [Method reference](docs/METHODS.md#errors).

## React

`@rainxyz/react` is headless: one context provider and hooks, with no data-fetching layer.

```tsx
import { RainSdkProvider, useRainClient, useRainWalletAuth, useSessionState } from "@rainxyz/react";

<RainSdkProvider sdk={rain}>
  <App />
</RainSdkProvider>;

function Balances() {
  const state = useRainClient(ProviderId.rain); // { status: "loading" | "ready" | "error" }
  // state.client is a RainClient once ready; fetch with TanStack Query or plain effects
}

function Login({ wallet }: { wallet: RainProvider }) {
  const auth = useRainWalletAuth(wallet); // auth.state plus sendLoginCode, loginWithPasskey, …
  const session = useSessionState(wallet); // { status: "active", expiresAtEpochSeconds } | …
}
```

The state hooks use `useSyncExternalStore`, so they work under concurrent rendering and server
rendering. `useRainClient` reports `loading` on the server.

## Demo

`example/web` is a Vite + React demo of every provider and flow, sandbox only:

```bash
pnpm install
pnpm build
pnpm dev     # http://localhost:5173
```

It calls the Rain sandbox API (`https://api-dev.rain.xyz`) from the browser with an Api-Key you
type in. The key stays in memory and is cleared on reload. This is for demo purposes only: in
production, call the Rain API from your backend.

## Documentation

- [Method reference](docs/METHODS.md)
- [Auth Pull](docs/AUTH_PULL.md)
- [Turnkey support](docs/TURNKEY_SUPPORT.md)
- [Platform parity](docs/PARITY.md): every host-facing type across iOS, Android and the web
- [Contributing](CONTRIBUTING.md)

## License

Apache 2.0. See [LICENSE](LICENSE).
