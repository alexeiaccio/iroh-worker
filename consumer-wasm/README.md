# consumer-wasm — W4 wasm harness (scaffolded, not yet buildable)

This crate is the in-browser mirror of `consumer/`: the **real** iroh 1.0.3 +
iroh-docs 0.101 wasm stack (the exact Spectre Pocket / S7 surface) connected
to a relay via `RelayMode::Custom`, driven from a test page.

## Status: blocked on a crates.io packaging issue

`cargo build --target wasm32-unknown-unknown` fails inside `mio`:

```
error: This wasm target is unsupported by mio. If using Tokio, disable the net feature.
```

Cause: `iroh-relay 1.0.3` (a non-optional dependency of `iroh`) depends on
`hyper` with features `server`, `client`, `http1`, which pulls `tokio`'s
`net` feature → `mio`, which does not compile for wasm32. Feature-unifying on
wasm therefore fails regardless of `default-features = false`.

## Unblock options (pick any, then this crate builds)

1. Build the docs stack from the **iroh 1.0.3 source workspace** (its own
   wasm tests run there, so the deps compile for wasm inside the repo).
2. Patch crates.io sources: gate `hyper`/`hyper-util` behind
   `[target.'cfg(not(wasm))']` in `iroh-relay` (a two-line Cargo.toml
   change), and disable tokio `net` for `backon`/`bao-tree` on wasm.
3. Cargo `[patch]` + `[replace]` with the above.

## What this crate does once it builds

Exported to JS via wasm-bindgen:

- `init_session(relay_url) -> u32` — full docs engine on a custom-relay
  endpoint.
- `create_and_share(id, key, value) -> ticket` — doc + `set_bytes` + share
  with `AddrInfoOptions::RelayAndAddresses`.
- `join_and_stats(id, ticket, key, timeout_ms) -> stats` —
  `import_and_subscribe`; returns `{ got_entry, insert_events, sync_finished }`.

Drive two sessions (tabs) through the join flow repeatedly and compare
outcomes worker-relay vs n0-relay per `.wayfinder/research/w4-attempt-log.md`.
