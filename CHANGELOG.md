# Changelog

All notable changes to Rescue Hub are documented here.
The version number in this file matches `package.json` and `src/version.ts`.

## 1.0.0 — 2026-12-17

First open-source release.

- Client-side scan of Cosmos bank balances across the chains listed in the Chain Registry.
- IBC denom-trace decoding, return-channel health (open channel, Tendermint client status, fee balance), and one-hop unwind with a multi-hop checklist.
- Route simulator that tells a canonical hop, an unwind, and a double wrap apart, and checks Osmosis and LDEX asset lists.
- Read-only mode that prints a ready `tx ibc-transfer transfer` command.
- Wallets: Spider Vault, Keplr, and Cosmostation. Keys never leave the extension.
- English by default, Italian optional, with flag icons.
- Default chains include LUXA, the Hub, Osmosis, Celestia, Noble, Secret, Neutron, Stride, Akash, Injective, Kava, Juno, Kujira, dYdX, Axelar, Terra, Sei, Persistence, Archway, Dymension, Babylon, and GenesisL1, plus a one-click list of further mainnets.
