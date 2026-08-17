---
id: W2
title: Durable Object relay hub
type: prototype
status: closed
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

## Resolution

Closed 2026-08-17. Built and verified end-to-end. This ticket became the
implementation of the Worker, not just a spike.

**Decision: hub DO + Hibernation.** A single `RelayHub` Durable Object
(`idFromName("hub")`) holds the node_id → socket map, registered by the key
revealed in `ClientAuth` (no auth token required — the open-relay model).
Hibernation API (`acceptWebSocket` + tags + alarm): the DO only wakes on
socket events; one 5s alarm drives keepalive (15s + jitter server Pings, 5s
pong deadline) and the 30s establish timeout. Classic (non-hibernating) WS
would keep the isolate busy for idle-but-open connections — rejected.

**Layout** (map files):
- `src/protocol.ts` — v2 codec: QUIC varints, all frame tags, postcard
  handshake (incl. the `serde_bytes` LEB128 prefix on ClientAuth signature),
  golden-vector tests. BLAKE3 derive_key cross-checked against the rust
  `blake3` crate byte-for-byte.
- `src/worker.ts` — `/ping` probe (CORS) + `/relay` upgrade validation and
  `Sec-WebSocket-Protocol` negotiation (v2 picked), routing into the hub.
- `src/hub.ts` — `RelayHub` DO (hibernation): challenge handshake with
  ed25519 signature verification (Web Crypto), datagram + batch forwarding
  (batches forwarded unchanged, src key set to sender), EndpointGone via
  persisted `sentTo` inverse map (capped 256), duplicate-id demote/promote
  with Status(1)/(0), ping/pong, 64KiB packet + batch-size caps, silent drop
  for unknown dst.

**Verified evidence** (all against `wrangler dev` on 127.0.0.1:8787):
- `test/codec.test.ts` — 28 vitest unit tests incl. upstream golden frame
  vectors and the rust-cross-checked blake3 derive_key.
- `test/loopback.mjs` — 14 raw-WS integration tests: handshake +/−,
  single + batch A→B, unknown-dst + self-datagram, EndpointGone,
  ping/pong echo, server keepalive, duplicate-id Status, auth enforcement,
  subprotocol negotiation, upgrade validation. All pass.
- `test/integration.test.mjs` — vitest wrapper of the same flow. Pass.
- `client-probe/` — **real `iroh-relay` 1.0.3 client** (native, same WS path
  as browsers): both handshakes, A→B and B→A datagrams, EndpointGone,
  client Ping→Pong, server keepalive. ALL PASS. This is the wire-format
  proof — the real client signs with `blake3::derive_key` exactly as our
  server verifies.
- `test/browser.html` + `test/serve.mjs` — browser check driven in a real
  Chromium via Playwright: two native `window.WebSocket` clients do the full
  handshake (WebCrypto Ed25519) and both datagram directions. ALL PASS.
- Latency (local miniflare/workerd): A→B forward p50=0.40ms p99=2.29ms;
  A→B→A rtt p50=0.73ms p99=2.96ms; handshake p50=3.10ms. Cost: one hub DO,
  sockets free via hibernation; alarm runs 5s while any socket is open.

**Notable bugs found & fixed during the spike** (worth recording):
- `deserializeAttachment()` returns a fresh object per call — mutating it in
  one handler and re-serializing elsewhere silently lost `authed`. Fixed via
  an in-memory per-socket attachment cache.
- Relay→client datagram must carry the *sender's* key (was dst key).
- Real ClientAuth is postcard `[32B key][LEB128(64)+64B sig]` — the
  `serde_bytes` prefix; initial raw 32+64 decode broke the real client.
- Batching: upstream forwards batches unchanged (segment_size preserved);
  the reference PoC's "split into singles" is NOT upstream behavior.

W3 (client config: `RelayMode::Custom` + ticket embed) can now be validated
against this relay.
