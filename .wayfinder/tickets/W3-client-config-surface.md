---
id: W3
title: Client config surface
type: task
status: closed
blocked_by: []
assigned: dev
---

## Question

How does a consumer app point its iroh endpoint at the Worker relay? iroh
supports `RelayMode::Custom(relay_map)` and `Builder::relay_mode(...)` — wire
it up in a real consumer and confirm the share ticket embeds the custom relay
URL so peers dial through the Worker.

## What we know

- Spectre Pocket's wrapper crate (`crates/spectre-sync`) currently uses
  `presets::N0` + `.clear_address_lookup()`; the relay URL is not configurable
  today (S1 left `RelayMode::Custom` as the config surface, nothing reads it).
- Ticket sharing already uses `AddrInfoOptions::RelayAndAddresses`, so once
  the endpoint binds a custom relay, tickets should carry it — needs
  verification, not assumption.
- The custom relay must be TLS-valid for browsers (`wss://` with a real cert;
  workers.dev / custom domain both qualify).

## Acceptance

- A minimal consumer (Spectre Pocket or a standalone example crate) that
  starts with `RelayMode::Custom` pointing at a Worker URL, shares a ticket,
  and the ticket's embedded relay URL is the Worker's.
- Config surface decided: hardcoded build-time constant, env/flag, or
  runtime-callable — document the tradeoff (wasm build-time is simplest).
- The join flow works end-to-end against the Worker relay (ties into W4).

## Resolution

Closed 2026-08-17. Consumer built and verified against the W2 relay
(`consumer/` crate).

**Config surface decided: runtime env var / build-time default.** The
consumer reads `RELAY_URL` (env) falling back to a default constant
(`http://127.0.0.1:8787`). For a wasm consumer the equivalent is a
build-time constant via `env!`/`option_env!` — i.e. the relay URL is
compile-time configuration for browser builds (a browser app cannot read an
env var at runtime), which matches how Spectre Pocket would hardcode it.
Native builds can take it from env. Both are trivial to wire;
`RelayMode::Custom(RelayMap)` is the single config surface — no `presets::N0`
needed.

**Evidence (real iroh 1.0.3 + iroh-docs 0.101 native docs engine through the
Worker relay at `http://127.0.0.1:8787`):**
- Two endpoints (docs + gossip + blobs mounted via `Router`) built with
  `Endpoint::builder(presets::Minimal).relay_mode(RelayMode::custom([url]))`.
- Both reach `online()`: the endpoint relay-actor logs
  `home is now relay http://127.0.0.1:8787/, was None`.
- A creates a doc, writes `greeting`, shares with
  `AddrInfoOptions::RelayAndAddresses`. Parsed `DocTicket` shows
  `relays = [RelayUrl("http://127.0.0.1:8787/")]` — **the ticket embeds the
  Worker's relay URL** (core acceptance).
- B `import_and_subscribe`s the ticket (auto-starts sync); receives
  `LiveEvent::InsertRemote` for `greeting` from A; engine logs
  `sync finished sent=0 recv=1`. **End-to-end docs sync through the Worker
  relay works on the native stack.**

W4's experiment now has its harness: swap the relay URL and run the same
join flow repeatedly (native here; wasm/browser is the remaining S7
question).
