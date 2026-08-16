---
id: W2
title: Durable Object relay hub
type: prototype
status: open
blocked_by: [W1]
assigned:
---

## Question

Can a Cloudflare Durable Object host the relay hub: a `node_id → WebSocket`
map that forwards `ClientToRelayDatagram` frames to the destination's
connection, with correct lifecycle semantics? Build the spike and measure
whether latency/cost make it viable for a browser-only relay.

## Design sketch

- One DO holds the relay's connection map; Worker accepts
  `wss://<worker>/relay` upgrades and routes the connection into the DO via
  `WebSocketPair` (classic or hibernation API).
- Server side of the W1 handshake, then:
  - `ClientToRelayDatagram`/`Batch` → look up dst pubkey → forward as
    `RelayToClientDatagram`/`Batch`; unknown dst → drop (native relays do the
    same or send an error).
  - Client disconnect → broadcast `EndpointGone` for that node id.
  - Ping/pong keepalive both directions; idle disconnect.
- Limits to mirror from `iroh-relay/src/server.rs`: max connections per node,
  max message size, max pending (backpressure) — decide what's enforceable on
  Workers (WS message size caps, DO single-writer, alarm-driven cleanup).

## Open questions for the spike

- Hibernation API vs classic WS in DO: which survives the relay's idle-but-open
  connections without burning wall-clock time?
- Connection identity: a node may open several WS connections (reconnects) —
  how does the real relay dedupe/evict, and can we match it cheaply?
- Does the wasm client tolerate a relay that drops frames under load (S7-style
  "Failed to establish connection"), i.e. how much fidelity is actually needed?

## Existing reference (2026-08-16)

`sternelee/iroh-relay-worker` is a working Workers+DO relay PoC: explicit
challenge handshake, per-endpoint-DO routing with Hibernation, datagram
fan-out, Ping/Pong/EndpointGone — passing against the real iroh-relay client
and a browser-chat app. Full notes:
`.wayfinder/research/iroh-relay-worker-reference.md`.

Implications for this ticket:
- Per-endpoint DO routing **requires a pre-auth route key** (the PoC uses an
  auth token). An open, no-auth relay (our use case) needs a **single hub DO**
  that registers connections by the key revealed in `ClientAuth` — the
  hub-vs-per-endpoint tradeoff is decided here.
- Stack can be workers-rs (the PoC's) or TS; the codec is small either way.

## Acceptance

- Two browser tabs in the same Worker relay exchange datagrams end-to-end
  (loopback test harness with raw WS in vitest + a manual browser check).
- Latency/cost numbers: p50/p99 forward latency, connection cost per DO,
  and the decision on classic vs hibernation.
