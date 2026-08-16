---
id: W1
title: Relay protocol wire format
type: research
status: in_progress
blocked_by: []
assigned: dev
---

## Question

What exactly does an iroh client speak to the relay server over WebSocket?
Document the wire format from `iroh-relay 1.0.3` so the TypeScript server can
be written against a spec. This is the foundation for W2 — everything else
hangs off the frame layer.

## What we already know

- Browser clients connect to `wss://<relay>/relay` and speak the same relay
  protocol as native clients do over QUIC (frame layer is transport-agnostic).
- Frame tags (`src/protos/common.rs`): `ServerChallenge=0`, `ClientAuth=1`,
  `ServerConfirmsAuth=2`, `ServerDeniesAuth=3`, `ClientToRelayDatagram=4`,
  `ClientToRelayDatagramBatch=5`, `RelayToClientDatagram=6`,
  `RelayToClientDatagramBatch=7`, `EndpointGone=8`, `Ping=9`, `Pong=10`.
- Tags are QUIC-encoded **varints**; datagram frames carry a 32-byte pubkey +
  ECN byte(s) + payload; batch frames add u16 segment sizes.
- The handshake (`src/protos/handshake.rs`) is challenge → client auth →
  server confirms/denies.

## Acceptance

- A markdown spec (`.wayfinder/research/relay-protocol.md`) covering: varint
  encoding, every frame tag with byte layout, the handshake state machine
  (client and server side), keepalive/ping semantics, and any transport
  differences between the WS and QUIC paths.
- Confirm which frames the **wasm/WS** client actually exercises (the QUIC
  client may use more, e.g. streams) — the Worker only needs the WS subset.
- Note the exact frame/connection limits the server enforces
  (`src/server.rs`), so W2 can mirror them.
