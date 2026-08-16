---
id: W4
title: Does a custom relay change the S7 dial outcome?
type: research
status: open
blocked_by: [W2, W3]
assigned:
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
