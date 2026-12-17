# Contributing

Rescue Hub is MIT-licensed. Issues and pull requests are welcome.
The current version is **1.0.0**.

## Setup

```bash
npm install
npm test
npm run dev
```

`npm test` checks the denom hash, the unwind classifier, and bech32 prefix conversion. `npm run build` typechecks and produces `dist/`.

Do not commit `node_modules`, `.env` files, or wallet seeds. This app has no server and must not gain one that holds keys.

## Adding a chain

Most mainnets need no code change. The diagnose screen searches the [Cosmos Chain Registry](https://github.com/cosmos/chain-registry) index at `https://chains.cosmos.directory/` and loads `https://chains.cosmos.directory/<chain_name>` when the user adds that name.

To ship a chain in the product:

1. Confirm the registry `chain_name` (not the chain id). It must be `status: live` and `network_type: mainnet`, or the index filter in `fetchChainIndex` drops it.
2. Add the `chain_name` to `DEFAULT_CHAIN_NAMES` in `src/lib/registry.ts` if every scan should include it, or to `EXTRA_CHAIN_NAMES` if it should appear under **More chains** and stay off until clicked.
3. If Keplr, Spider Vault, or Cosmostation already ship the chain, add its `chain_id` to `KNOWN_CHAIN_IDS` in `src/lib/wallets.ts`. Unknown chain ids go through `experimentalSuggestChain` before `enable`, which opens an extra wallet approval.
4. Bump `CHAINS_VERSION` in `src/App.tsx` when you add a new default. Otherwise browsers that already saved a chain list will not pick the new name up.
5. Reload, scan an address that holds a balance on that chain, and confirm the denom trace, the return channel, and the CLI binary (`daemon_name` from the registry).

A chain that is not in the registry yet can still be added by extending `normalizeChain` with a hand-written record, but prefer a registry pull request so REST, fee denom, bech32 prefix, and IBC files stay in one place.

### What the registry record must contain

`loadChain` reads:

- `chain_id`, `bech32_prefix`, `slip44`, `daemon_name`
- `fees.fee_tokens[0]` for the gas denom and gas prices
- `apis.rest` / `apis.rpc` (https only), with `https://rest.cosmos.directory/<name>` tried first
- `assets` (top-level or under `chain.assets`) so symbols, decimals, and listed `ibc/` denoms resolve

Addresses are converted across chains only when `slip44` matches. Secret (`529`) and Injective (`60`) are not derived from a `cosmos1` address.

### IBC channels

The simulator loads `_IBC/<name-a>-<name-b>.json` from the chain registry (names sorted alphabetically). A missing file means there is no canonical channel to simulate. Unwind does not use that file: it uses the first hop of the on-chain denom trace and checks the channel on the chain that holds the voucher.

## Pull requests

- Keep changes focused. A chain-list edit does not need a UI rewrite.
- Run `npm test` and `npm run build`.
- Describe how you verified a scan or a simulated route if the change touches IBC, wallets, or signing.
- Add a dated entry under a new version heading in `CHANGELOG.md`, and set the same version in `package.json` and `src/version.ts`.

## Versioning

Versions follow `MAJOR.MINOR.PATCH`.

- PATCH: copy, a chain added to the extra list, a bugfix that does not change the transfer message.
- MINOR: a new screen, a new wallet, or a new default chain set.
- MAJOR: a breaking change to saved settings, the CLI shape, or the way an unwind hop is chosen.
