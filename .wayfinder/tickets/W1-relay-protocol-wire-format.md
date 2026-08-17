---
id: W1
title: Relay protocol wire format
type: research
status: closed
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

## Resolution

Closed 2026-08-16. Spec written from `iroh-relay 1.0.3` (tag `v1.0.3`,
`f2eb930`) sources, cross-checked against the verified PoC
(`sternelee/iroh-relay-worker`): `.wayfinder/research/relay-protocol.md`.

Key findings beyond the ticket's prior knowledge:

- **In 1.0.3 all relay traffic is WebSocket** — native clients included.
  The QUIC endpoint (7842, ALPN `/iroh-qad/0`) is QAD-only and carries no
  relay frames. There are no WS-vs-QUIC transport differences to model.
- Frame tags 0–13 are QUIC-varints (all 1 byte); handshake frames (0–3) are
  postcard-encoded payloads, relay frames (4–13) are raw binary.
- The signature message is `blake3::derive_key("iroh-relay handshake v1
  challenge signature", challenge)`; the server always verifies it against
  the pubkey *inside* `ClientAuth` (no pre-shared key needed → an open relay
  still gets authentication; W2's no-auth hub is safe).
- Batches (5/7) are forwarded **unchanged** by the server (segment_size
  preserved); splitting is client-side. The PoC's "split into singles" is
  NOT upstream behavior.
- Duplicate endpoint ids: new connection becomes active, old gets
  `Status(1)`; on active drop, most recent inactive is promoted + `Status(0)`.
- `EndpointGone` is broadcast only to `sent_to[id]` peers, not everyone.
- Server limits to mirror: 64 KiB packets, 1 MiB WS frames, 512-message
  per-client queue, 2 s write timeout, 15 s + jitter ping, 5 s pong timeout,
  30 s establish timeout.
- Golden frame vectors captured from upstream test snapshots (Ping/Pong/
  EndpointGone/Status/Datagram/Batch) for the W2 codec tests.
- Concealed (RFC 5705) auth confirmed impossible on Workers and unused by
  browsers; the explicit-challenge path is universal.

W2 can now be implemented directly from `research/relay-protocol.md`.
