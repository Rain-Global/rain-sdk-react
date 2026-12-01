# Contributing

## Prerequisites

- Node 24 LTS (`.nvmrc`); 22.12 or later works.
- pnpm 12.9.1 (`corepack enable` picks it up from `packageManager`).

## Build & test

```bash
pnpm install
pnpm test          # Vitest, every package
pnpm typecheck     # tsc across the workspace (packages resolve each other's src)
pnpm build         # tsdown, every publishable package, in dependency order
pnpm dev           # the demo at http://localhost:5173
```

## Checks CI runs

Every PR runs one named check per leg. Run the same things locally before pushing:

```bash
pnpm typecheck && pnpm lint          # Typecheck + lint (Biome)
pnpm test                            # Unit tests
pnpm build && pnpm check:packages    # Build + publint + arethetypeswrong
pnpm check:size                      # size-limit budgets (.size-limit.json)
pnpm check:api                       # API reports unchanged (rain-*/api/*.api.md)
pnpm check:parity                    # parity/web.json current; error codes match iOS and Android
pnpm check:deps                      # Vendor-free core and adapter isolation (dependency-cruiser)
pnpm check:neutrality                # No vendor type in @rainxyz/wallet's emitted .d.ts
pnpm check:ssr                       # Every entry point imports under Node with no DOM
```

`pnpm format` applies Biome's formatting and import ordering in place; commit the result. After a
public API change, run `pnpm build && pnpm api:update && pnpm parity:update` and commit the
regenerated reports and manifest.

## Before opening a PR

- Everything above green locally.
- If you changed the public API, update `docs/METHODS.md` and `docs/PARITY.md` to match, and add a
  changeset (`pnpm changeset`). All packages release on one version.
- A new member on `WalletProvider`, `ProviderDescriptor` or `RainClient` ships with a default
  wherever one makes sense. Hosts implement these interfaces (they are `@experimental`), and a
  required member breaks every host implementation at compile time.
- A host-facing change lands on iOS and Android too. Name the paired PRs in the description.

## Pull requests from outside Rain

Rain develops the SDK in a private repository and publishes each release here as a single commit,
so a PR on this repository is never merged as it is. A maintainer applies your change in the private
repository, credits you with a `Co-authored-by:` trailer, and closes your PR when the release that
carries it is published. The steps above still apply, except the changeset, which the maintainer
adds.
