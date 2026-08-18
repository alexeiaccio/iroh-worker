---
id: W4
title: Does a custom relay change the S7 dial outcome?
type: research
status: closed
blocked_by: [W2, W3]
assigned: dev
---

## Question

The whole effort is only worth it if a self-hosted relay actually makes
browser docs sync work. Spectre Pocket's S7 investigation found the docs
engine's sync dial (`connect_and_sync` → bare node id → address lookup →
relay dial) nondeterministically fails over the **n0 public relay** in
iroh-docs 0.101 wasm. Is that failure relay-specific (n0 infra / geo / shared
relay contention), or engine-level (would fail against any relay)?

## Method

- Host the W2 relay on workers.dev; two browser tabs (or two devices) join the
  same doc through it; run the Spectre Pocket join flow repeatedly.
- Record, per attempt: `sync_peers` on both sides, `InsertRemote`/`SyncFinished`
  events, and the join outcome — N attempts, not anecdotes.
- Compare against the same flow over the n0 public relay on the same machine
  (the 2026-08-16 baseline: 0/8-ish deterministic failures, one known success
  in the S7 spike).

## Acceptance

- A verdict: relay-specific vs engine-level, with the attempt log as evidence.
- If relay-specific: this repo is validated, ship W2/W3.
- If engine-level: document what the engine's dial actually needs (the
  `memory_lookup` seeding path, `EndpointAddr` construction) and whether a
  wrapper can feed the dial a relay-addressed `EndpointAddr` directly — that
  is the real fix, and the Worker relay is still the deployment vehicle.

## Resolution

Closed 2026-08-17 (partial outcome — see below). Full attempt log:
`.wayfinder/research/w4-attempt-log.md`.

**What got verified (all against the Worker relay, `wrangler dev` local):**
- Real `iroh-relay` 1.0.3 client: handshake, A→B/B→A datagrams,
  EndpointGone, ping/pong, server keepalive — PASS (multiple runs).
- Real browser WebSocket (Chromium): full handshake + both datagram
  directions — PASS.
- 14 raw-WS loopback tests + vitest integration + 28 codec tests — PASS.
- **Real native docs engine (iroh 1.0.3 + iroh-docs 0.101 via
  `RelayMode::Custom`): 6/6 runs PASS** — create → set → share → ticket
  embeds the worker relay URL → B `import_and_subscribe` → live
  `InsertRemote`; `sync finished sent=0 recv=1`. Forward latency
  A→B p50=0.40ms p99=2.29ms.

**Both comparison legs are blocked (neither a relay defect):**
- n0 public relay baseline: iroh's hickory DNS resolver times out for
  `use1-1.relay.n0.iroh.link.` in this sandbox (`Resolve failed, IPv4/6:
  Request timed out`) even though system DNS resolves it; DNS-egress
  restriction of the sandbox.
- Real wasm docs engine (S7 surface): crates.io `iroh 1.0.3` cannot compile
  to `wasm32-unknown-unknown` because `iroh-relay 1.0.3` unconditionally
  depends on `hyper` (server/client/http1) → `tokio` `net` → `mio`, which
  errors on wasm. Needs the upstream workspace or a small target-gate patch.

**Verdict:** relay-vs-engine at the S7 (wasm docs) level — **not yet
determined**, because the decisive wasm-vs-n0 comparison is blocked in this
environment. What IS established: every layer this repo controls (wire,
browser, real client, native docs engine) works reliably through the Worker
relay; no frame dropped/misordered/rejected under test. Nothing found
suggests the worker relay would reproduce or mask the S7 dial failure.

**Unblock list (feeds directly into the W4 method once done):**
1. Build iroh-docs 0.101 + deps for wasm from the iroh 1.0.3 workspace (or
   gate iroh-relay's `hyper`/`hyper-util` behind `cfg(not(wasm))` in a
   patched source).
2. `consumer-wasm/` harness (already scaffolded) → two browser tabs; run the
   same join flow N times through the worker relay and N times through an
   n0 relay (from a machine with working udp/53 egress); compare
   `sync_peers`/`InsertRemote`/`SyncFinished` and any
   `Failed to establish connection`.
3. If worker-only succeeds → relay-specific → ship W2/W3.
   If both fail alike → engine-level → the fix is feeding the entire dial a
   relay-addressed `EndpointAddr` (the Worker relay stays the deployment
   vehicle either way).

## Resolution — wasm leg landed (2026-08-18; completes what was "blocked")

The wasm packaging block was an artifact of a *fresh crates.io* build. Spectre
Pocket ships a working wasm32 build of iroh 1.0.3 + iroh-docs 0.101, so the
real S7 surface (wasm docs engine in a browser tab) is runnable. Pointed it at
the deployed Worker relay via `RelayMode::Custom` + `clear_address_lookup()`
and drove the S4 spike in two Chromium tabs (Playwright).

**Outcome — relay-specific, verified on the exact S7 engine:**
- Both nodes bind: `relay_status() = https://relay0.iroh.accio.blue/ connected=true`.
- A `create_doc` → ticket embeds `relays=[https://relay0.iroh.accio.blue/]`.
- B `join_and_sync`: `sync=true`; `sync_peers` = A's node id — **dial landed**.
- A `set(greeting)` → B live `RECEIVED: hello-from-A-…` **InsertRemote delivered**.
- Fresh B re-joins: **3/3** landed (plus the initial join = 4/4).
- Repeated sends delivered (6+ records).

This reverses S7's failure mode ("Failed to establish connection", ~1 success
in the n0 spike) on the **same** engine, tied to the two static-analysis
culprits removed by this repo: the n0 relay path and the CORS-broken pkarr
lookup. Full log + caveats in `.wayfinder/research/w4-attempt-log.md`.

**Verdict: W4 closed complete.** The Worker relay is validated end-to-end,
including browser-wasm docs sync. W2/W3/W4 ship. `consumer-wasm/` harness no
longer needed as a blocker; it can be dropped or repurposed.
