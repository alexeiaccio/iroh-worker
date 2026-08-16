---
id: W3
title: Client config surface
type: task
status: open
blocked_by: []
assigned:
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
