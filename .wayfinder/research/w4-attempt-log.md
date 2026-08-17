# W4 — attempt log & evidence (2026-08-17)

The S7 question: *does the docs engine's sync dial
(`SyncFinished → "Failed to establish connection"`, seen in iroh-docs 0.101
wasm over the n0 public relay) behave differently over a self-hosted relay?*

Every layer that this repo controls was verified against the worker relay
(`wrangler dev` on `127.0.0.1:8787`, hub DO + hibernation). The two
comparison legs (n0 public relay; real *wasm* docs engine) are both blocked
by environment/upstream issues, documented below. Verdict is "not yet
determined" at the wasm-engine level — with the exact unblock list.

## Verified against the Worker relay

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
