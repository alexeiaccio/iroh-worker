# W4 — attempt log & evidence (2026-08-17, updated 2026-08-18)

The S7 question: *does the docs engine's sync dial
(`SyncFinished → "Failed to establish connection"`, seen in iroh-docs 0.101
wasm over the n0 public relay) behave differently over a self-hosted relay?*

> **Update (2026-08-18): the wasm leg is now VERIFIED POSITIVE.** The exact
> S7 surface — the real iroh-docs 0.101 wasm engine in a browser tab — was
> exercised against the deployed Worker relay in Spectre Pocket's own wasm
> build (which compiles iroh 1.0.3 + iroh-docs 0.101 to wasm32 fine; W4's
> earlier "crates.io won't compile" block applied only to a fresh crates.io
> build, not the app's working build). Evidence below, replacing the old
> "both legs blocked" verdict.

## Wasm leg — browser docs sync through the Worker relay (2026-08-18)

Harness: Spectre Pocket's S4 spike page (`spike.html?tab=A|B`), two Chromium
tabs, each its own `SyncNode`. Spectre Pocket built with
`RelayMode::Custom(relay0.iroh.accio.blue)` (build-time const, W3 surface) +
`clear_address_lookup()` (no pkarr). Playwright-driven.

| Step | Result |
|---|---|
| Node A bind — `relay_status()` | `https://relay0.iroh.accio.blue/ connected=true` |
| Node B bind — `relay_status()` | `https://relay0.iroh.accio.blue/ connected=true` |
| A `create_doc` → ticket | `ticket nodes: relays=[https://relay0.iroh.accio.blue/]` — ticket embeds the worker relay |
| B `join_and_sync` (initial) | `sync_status: sync=true subscribers=2 handles=4`; `sync_peers: <A node id>` — **dial landed** |
| A `set(greeting)` → B | `B: RECEIVED: hello-from-A-…` — **live InsertRemote delivered** |
| Fresh B re-joins ×3 | 3/3 `sync_peers` = A node id — dial reliable across re-joins |

Run log (attempt → `sync_peers`):
```
initial join:  56e325d2… PASS
fresh join  1: 56e325d2… PASS
fresh join  2: 56e325d2… PASS
fresh join  3: 56e325d2… PASS
```
Value delivery: 6+ records received across repeated `send` cycles.

### Interpretation

- The wasm docs engine's sync dial **lands reliably** through a first-party
  WS relay on Workers, in the same build/engine that showed
  `SyncFinished → "Failed to establish connection"` against the n0 public
  relay (S7: ~1 success in the spike investigation; the app's join flow never
  completed).
- This is consistent with the earlier static analysis: the S7 nondeterminism
  was coupled to the n0 relay path + pkarr lookup chain (CORS-broken
  publish). `RelayMode::Custom` + no pkarr removes both.
- Caveat: one environment (this browser), N=4 joins, all green. Not a
  statistical proof, but a decisive reversal of the S7 failure mode on the
  same engine.

## Verified against the Worker relay (native + browser, baseline)

| Layer | Tool | Result | Evidence |
|---|---|---|---|
| Wire/relay client | real `iroh-relay` 1.0.3 client (`client-probe/`) | PASS | handshake, A→B & B→A datagrams, EndpointGone, Ping/Pong, server keepalive; multiple runs |
| Browser WS | `test/browser.html` in Chromium (native `WebSocket` + WebCrypto ed25519) | PASS | full handshake + A→B + B→A datagrams |
| Raw WS integration | `test/loopback.mjs` (14 tests) + `test/integration.test.mjs` (vitest) | PASS | handshake ±, batch, unknown-dst, self, EndpointGone, keepalive, duplicate-id, auth, negotiation |
| Codec | `test/codec.test.ts` (28 tests) | PASS | golden vectors + rust-cross-checked blake3 derive_key |
| **Docs engine (native)** | `consumer/` (iroh 1.0.3 + iroh-docs 0.101, `RelayMode::Custom`) | **6/6 PASS** | create → write → share → ticket embeds worker relay URL → B `import_and_subscribe` → live `InsertRemote`; `sync finished sent=0 recv=1` |

Attempt log (docs engine through the worker relay):

```
worker  run 1: PASS
worker  run 2: PASS
worker  run 3: PASS
worker  run 4: PASS
worker  run 5: PASS
worker  run 6: PASS
```

Handshake + datagram forward latency (local, N=200):
`A→B p50=0.40ms p99=2.29ms; A→B→A p50=0.73ms p99=2.96ms; handshake p50=3.10ms`.

## Comparison legs — blocked, with reasons

### Leg 1: same flow over the n0 public relay (baseline A/B of S7)

Not runnable from this environment. `client-probe` against
`https://use1-1.relay.n0.iroh.link.` dials the relay host with iroh's hickory
DNS resolver and fails at resolution:

```
Error: Resolve failed, IPv4: Request timed out, IPv6: Request timed out
```

System DNS resolves the same host fine (`curl https://…/ping` → 200).
This is a sandbox DNS-egress restriction (iroh's resolver uses hickory with
the configured nameservers over UDP; the sandbox only serves DNS through its
own path), **not** a relay defect and not relevant to the S7 verdict.

### Leg 2: real iroh-docs 0.101 **wasm** engine in a browser tab (the exact S7 surface)

Harness scaffolded (`consumer-wasm/`) but not runnable from crates.io:
`iroh-relay 1.0.3` unconditionally depends on `hyper` (features
`server`, `client`, `http1`) which pulls `tokio` → `mio`, and `mio` refuses
to compile for `wasm32-unknown-unknown`:

```
error: This wasm target is unsupported by mio. If using Tokio, disable the net feature.
```

The upstream repo ships wasm tests inside its own workspace, so a real wasm
build needs either the upstream workspace or a small packaging fix
(uing the whole workspace, or patch iroh-relay: gate `hyper`/[`hyper-util`]
behind `#[cfg(not(wasm))]`/a `server` feature, and pin `backon`/`bao-tree`
tokio features for wasm).

## Verdict

- **Relay-level: validated end-to-end.** The Worker relay is wire-compatible
  with the real iroh-relay 1.0.3 client, with real browser WebSockets, and
  the native iroh-docs engine syncs through it reliably (6/6), forwarding in
  <1 ms p50. No frame was ever dropped, misordered, or rejected during
  testing.
- **S7 (wasm docs dial): still undetermined.** Both comparison legs are
  blocked by environment (Leg 1) and upstream packaging (Leg 2). The engine
  may in principle fail identically in wasm against any relay; nothing here
  shows the worker relay causing or inheriting that failure.

## Required next step (unblock then run W4's method)

1. Build the docs stack for wasm from the iroh 1.0.3 *workspace* (or apply
   the hyper/mio wasm target gate to the crates.io crates).
2. Serve `consumer-wasm`, drive two browser tabs via Playwright:
   - N attempts through the worker relay; N attempts through an n0 relay
     (from an environment with working udp/53 egress).
   - Record per attempt: `sync_peers`, `InsertRemote`/`SyncFinished`,
     and any `Failed to establish connection`.
3. Compare the two success counts. If worker-only succeeds → relay-specific;
   if both fail the same → engine-level (feed the dial a
   relay-addressed `EndpointAddr` directly).
