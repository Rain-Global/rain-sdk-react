# Auth Pull integration (web)

Auth Pull lets a card authorization draw funds directly from the user's wallet into their Rain
collateral contract. When an authorization arrives for a user whose tenant is enabled for Auth
Pull, Rain pulls the full amount in USDC from that wallet before approving the authorization.

**What the SDK does:** sets and inspects the ERC-20 allowance that makes the pull possible.
**What the SDK does not do:** the pull itself. That is Rain's `transferFrom`, executed server-side
with no app involvement.

Four `RainClient` methods cover the whole surface:

| Method | Purpose |
| --- | --- |
| `approveTokenAllowance({ chainId, contractAddress, spender, amount? })` | Approve the user's collateral contract to spend the user's USDC |
| `getTokenAllowance({ chainId, contractAddress, spender, owner? })` | Read the current allowance |
| `estimateApprovalFee({ chainId, contractAddress, spender, amount? })` | Price the approval before submitting it |
| `confirmTokenAllowance({ transactionHash, chainId, contractAddress, spender, amount?, owner? })` | Wait for a successful receipt and read back the resulting allowance |

See the [Method reference](METHODS.md#auth-pull) for the result types.

---

## Prerequisites

Before an authorization can pull:

1. The tenant is enabled for Auth Pull. Contact Rain.
2. The user has a wallet address associated with their Rain account on a supported chain, and that
   wallet is an admin of the user's collateral contract there.
3. That wallet holds USDC on that chain.
4. That wallet can pay for the approval transaction: native gas, unless the provider sponsors fees
   (Turnkey and the Rain wallet with `sponsorGas` on).
5. That wallet has approved the user's collateral contract. This is the part the SDK performs.

For step 5 the SDK also needs `RainSdkBuilder.authPullConfig(config)`: the canonical token contract
per chain. Every Auth Pull method fails closed without it.

## Supported chains and assets

USDC is the only asset while Auth Pull is in beta.

### Sandbox

| Chain | Chain id | USDC |
| --- | --- | --- |
| Base Sepolia | `84532` (`RainChain.baseSepolia`) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Arbitrum Sepolia | `421614` (`RainChain.arbitrumSepolia`) | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` |

### Production

| Chain | Chain id | USDC |
| --- | --- | --- |
| Base | `8453` (`RainChain.baseMainnet`) | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| Arbitrum | `42161` (`RainChain.arbitrumMainnet`) | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` |

All four are in the SDK's built-in token registry, so balance and allowance reads resolve USDC's
decimals with no `registerTokens` call and no on-chain lookup. The API takes a token address rather
than assuming USDC, so it keeps working when Rain adds assets.

`RainAuthPullChains` holds the two sets:

```ts
RainAuthPullChains.sandbox; // [84532, 421614]
RainAuthPullChains.production; // [8453, 42161]
```

**To gate UI, use `authPullChainIds` instead.** The environment's set is the wider answer; what a
built SDK accepts is that set narrowed by your `RainAuthPullConfig` and by which chains have an RPC
endpoint. `RainSdk` and `RainClient` both expose the resolved set, and React has a hook for it:

```ts
const enabled = rain.authPullChainIds; // or client.authPullChainIds, or useAuthPullChains()
if (!enabled.has(chainId)) return; // don't offer Auth Pull here
```

The two differ whenever a configuration is narrower than its environment, an RPC endpoint is
missing, or the configuration is `custom`, whose chains only the resolved set can enumerate. Use the
static sets only where no SDK exists yet, such as a chain picker built at startup.

## Environments must match

The sandbox and production chain sets are disjoint, and the USDC addresses differ between them.
Approving on the wrong environment's chain still mines a valid allowance, one that no
authorization will ever draw on, and on mainnet it costs the user real gas. `approve` succeeds
against any address, so nothing downstream would catch it.

The SDK therefore rejects a mismatched chain or token locally with `InvalidConfig` (`RAIN_102`),
before any wallet access.

The SDK has no Rain environment setting of its own; the `RainAuthPullConfig` you pass *is* the
environment, and its chains must belong to that environment's set. Auth Pull is disabled until the
builder receives one:

```ts
const rain = await RainSdk.builder()
  .rpcEndpoints(rpcEndpoints)
  .authPullConfig(RainAuthPullConfig.sandbox())
  .register(provider)
  .build();
```

The SDK then requires the canonical USDC contract on every approval, allowance read, confirmation
and fee estimate. A non-standard deployment (staging, a self-hosted gateway) uses
`RainAuthPullConfig.custom(tokenAddresses)`, which may draw chains from either environment's set but
nothing outside them.

## The spender

The spender is the user's collateral contract on the chain, the `proxyAddress` that
`GET /v1/issuing/users/{userId}/contracts` returns, one per user and per chain. Take it from the
Rain API and never from user input.

Before a non-zero approval or fee estimate the SDK asks the spender itself whether the wallet is one
of its admins, and refuses unless it answers yes. That read stops a typo, a plain address and a
contract of another kind. It does not prove that Rain issued the contract.

A zero amount, `getTokenAllowance` and `confirmTokenAllowance` accept any well-formed, non-zero
spender, so a wallet can still read or revoke an allowance it gave another spender.

A wallet that approved Rain's operator with an earlier build approves its collateral contract as
well, and revokes the operator with a zero amount only when Rain says so. The SDK cannot give the
operator a new allowance.

## Funding the wallet in sandbox

Testnet USDC comes from the [Circle faucet](https://faucet.circle.com/): choose Base Sepolia or
Arbitrum Sepolia and paste the wallet address associated with the Rain user. Native gas comes from
the usual chain faucet, unless the provider sponsors fees.

---

## Integration

### 1. Read the current allowance

The read is free. Do it before prompting the user, so a wallet that is already approved doesn't pay
for a redundant transaction.

```ts
const options = {
  chainId: RainChain.baseSepolia,
  contractAddress: usdcAddress,
  spender: contract.proxyAddress,
};
const allowance = await client.getTokenAllowance(options);

if (allowance.isUnlimited) {
  // Nothing to do.
} else if (allowance.covers(expectedSpend)) {
  // Enough for now.
} else {
  // Prompt for an approval.
}
```

`rawAmount` is the exact base-unit `bigint`; compare against it. `decimalAmount` and `formatted` are
for display, and an unlimited allowance formats as a meaningless 72-digit figure, so gate on
`isUnlimited` and show a label instead. `covers(amount)` answers from `rawAmount` and returns `false`
for an amount it can't represent (negative, or finer than the token's scale). `false` means "don't
rely on this allowance", not "approve more".

`isUnlimited` is exact (`rawAmount === RainTokenAllowance.UNLIMITED_RAW_AMOUNT`). Some tokens
decrement even a max allowance on every `transferFrom`, so a wallet approved as unlimited can later
report `false` while still holding an enormous allowance. Treat `false` as "compare `rawAmount`
against what you need", not "must re-approve".

### 2. Estimate the fee (optional)

```ts
const fee = await client.estimateApprovalFee(options); // e.g. "0.00042" ETH
```

Nothing is sent and the user isn't prompted. The estimate prices the exact calldata the approval
would send, and quotes the real on-chain cost even when the provider sponsors gas, so you can show
what sponsorship saves.

### 3. Approve

```ts
// Unlimited, Rain's recommendation, so the user never has to re-approve.
const { transactionHash } = await client.approveTokenAllowance(options);
```

An omitted `amount` means unlimited. Pass a decimal string to cap the allowance, and `"0"` to
revoke:

```ts
await client.approveTokenAllowance({ ...options, amount: "250" }); // cap at 250 USDC
await client.approveTokenAllowance({ ...options, amount: "0" }); // revoke
```

A capped approval is a standing balance, not a per-authorization budget: each pull consumes part of
it, and once it runs out the next authorization is declined. Unlimited avoids that failure mode.

**Changing a non-zero allowance.** The call writes the new value straight over the old one. USDC
accepts that on all four Auth Pull chains, but some ERC-20s (USDT and its clones) revert unless the
allowance is set to `0` first. The same rewrite is also the classic approval race: between the two
transactions, a spender that already holds an allowance can spend the old value and then the new
one. Neither applies to a Rain collateral contract on USDC today.

### 4. Confirm

`transactionHash` means submitted, not mined. Call `confirmTokenAllowance` before treating the user
as ready. It polls for a successful receipt for up to 60 s, retrying transient RPC failures, and
reads the allowance at the block that receipt landed in, so a load-balanced endpoint answering from
a lagging replica can't confirm against pre-approval state:

```ts
const updated = await client.confirmTokenAllowance({
  ...options,
  transactionHash,
  amount: "250", // omit for an unlimited approval
});
```

**The result can legitimately be lower than what you approved.** Auth Pull spends this allowance,
and USDC decrements it on every `transferFrom`, including a `uint256` max one. An authorization that
pulls between the receipt and the read leaves less than was approved, and that is a success.
Compare `rawAmount` (or `covers`) against what you still need rather than against what you asked
for.

Two outcomes are genuine failures and throw: a mined revoke that left a spendable allowance, and a
mined approval whose allowance is still zero, which is what a wrong owner, token or spender
produces. A reverted receipt throws `TransactionSimulationFailed`. No receipt within the window
throws `TransactionPending`, which means "not confirmed yet": confirm again or re-read the
allowance, don't re-approve.

Once the allowance is in place, the app has nothing more to do. Rain pulls the authorization amount
into the user's collateral contract at authorization time.

---

## Amounts and decimals

Amounts are decimal strings, as in `sendToken`. The SDK scales by the token's decimals and
**rejects** an amount finer than the token supports (`InvalidAmount`, `RAIN_406`) instead of
truncating it: `"1.2345678"` on 6-decimal USDC is an error, not `1.234567`.

**There is no `decimals` parameter.** Auth Pull resolves the scale itself, from trusted registry
metadata first and then a one-time strict on-chain `decimals()` read, and takes no override: a
caller-supplied scale is exactly the input that turns a 250 USDC approval into 250 million. An
unlimited approval skips resolution entirely.

**The approval path never guesses a scale.** An unresolvable token throws `TokenNotFound`
(`RAIN_102`). USDC on all four Auth Pull chains ships in the registry, so this only fires for a
token whose `decimals()` read fails. Register it with `registerTokens` if you hit it.

## Provider support

| Provider | Approve / allowance / fee estimate | Notes |
| --- | --- | --- |
| **Rain wallet** | Supported | Turnkey's pipeline below; sponsored while `sponsorGas` is on. |
| **Turnkey** | Supported | Approvals ride the same send pipeline as any other transaction, gated on Turnkey's broadcast chains (`ChainNotSupported`, `RAIN_104`, elsewhere). Base, Arbitrum and their testnets are all broadcast chains. |
| **Portal** | Supported | Portal's generic transaction path; its `eth_call` pre-simulation applies unchanged, so a doomed approval fails as `TransactionSimulationFailed` before broadcast. |
| **Privy** | Supported | `eth_call` simulation, then `switchChain` and `eth_sendTransaction` through Privy's EIP-1193 provider. |

The allowance itself is read over the SDK's own RPC endpoints (`eth_call`), never through the wallet
provider. The provider is asked for one thing: the wallet address to read the allowance for, and
only when `owner` is omitted. Pass `owner` and the read touches no wallet at all.

## Failure modes

| Code | Kind | When |
| --- | --- | --- |
| `RAIN_102` | `invalidConfig` | Auth Pull isn't configured, the token differs from the trusted one, the spender is the zero address or does not answer `isAdmin`, the input is malformed, the chain belongs to another environment, or the token reports decimals outside 0–77. Raised before the wallet signs. |
| `RAIN_102` | `tokenNotFound` | The token's decimals couldn't be established, so a capped amount can't be scaled safely. Never raised for an unlimited approval. |
| `RAIN_104` | `chainNotSupported` | The provider can't broadcast on this chain (Turnkey and the Rain wallet). |
| `RAIN_301` | `networkError` | An RPC read failed, or a mined approval's allowance couldn't be read back within the 60 s window. |
| `RAIN_302` | `transactionPending` | `confirmTokenAllowance` found no receipt within 60 s; `statusId` is the transaction hash. Confirm again; don't re-approve. |
| `RAIN_401` | `userRejected` | The user declined the prompt. |
| `RAIN_402` | `insufficientFunds` | Not enough native gas to submit the approval. |
| `RAIN_403` | `transactionSimulationFailed` | Preflight simulation reverted (providers that simulate), or the mined receipt reverted. |
| `RAIN_404` | `walletUnavailable` | The provider has no wallet address. Reachable on any approval or fee estimate, and on an allowance read or confirmation with `owner` omitted. |
| `RAIN_406` | `invalidAmount` | Negative, more decimal places than the token supports, past `uint256` max, or not a string. |
| `RAIN_407` | `walletNotAuthorized` | The spender says the wallet is not one of its admins. Raised for a non-zero approval or fee estimate. |
| `RAIN_501` | `providerError` | The wallet provider failed for its own reasons. |
| `RAIN_502` | `internalError` | ABI encoding failed, a Solana chain id was passed (approvals are EVM only), the `isAdmin` read did not decode, or a mined allowance contradicted the request. |

## Not covered

EIP-2612 `permit` approvals, non-USDC assets, and account-abstraction flows are out of scope for
this release.

## See also

- [Method reference](METHODS.md)
- The demo's **Auth Pull** screen runs this whole flow (`pnpm dev`, then **Auth Pull**)
- Rain's [Auth Pull documentation](https://docs.rain.xyz/docs/real-time-funding)
