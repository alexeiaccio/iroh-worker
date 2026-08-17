# iroh-worker — Wayfinder Map

> Map issue · local markdown tracker · label: `wayfinder:map`
> Tracking conventions: see `README.md` in this tracker. Tickets live in `tickets/`.

## Destination

A **Cloudflare Worker that speaks the iroh relay protocol** (server side) for
**browser clients**, deployable as a general relay that any iroh-in-wasm app
can point at via `RelayMode::Custom`. Deliverable: a working relay endpoint
(`wss://<worker>/relay`) that two browser tabs use to exchange iroh docs
traffic end-to-end, with the client-side config surface needed to point at it.

## Notes

- Domain: WebSocket infrastructure, Cloudflare Workers/Durable Objects,
  iroh relay protocol (iroh-relay 1.0.3).
- Origin story (Spectre Pocket sync debugging, 2026-08-16):
  - `dns.iroh.link`'s CORS preflight omits `access-control-allow-headers`, so
    the pkarr **publish PUT is blocked in every browser** — upstream n0 bug,
    native clients never notice (no CORS). (Spectre Pocket sidesteps it by
    dropping pkarr entirely; a relay does not need pkarr at all.)
  - S7 verdict (iroh-docs 0.101 wasm): browser↔browser docs sync over the n0
    public relay is unreliable — the docs engine's sync dial nondeterministically
    fails with `SyncFinished → "Failed to establish connection"`, even when
    relay WS, relay-address dialing, ALPN, and doc import all work.
  - Browser clients connect to `wss://<relay>/relay` and speak the **relay
    protocol over WebSocket** (native clients use QUIC).
- Scope decisions already made (2026-08-16):
  - **WebSocket-only server.** Workers cannot do raw UDP/QUIC, and our consumer
    is browser-based — the WS protocol path is the whole target.
  - **No pkarr/DNS discovery.** Clients configure the relay URL directly
    (`RelayMode::Custom`); tickets embed relay URLs, so peer discovery still
    works. (Also dodges the n0 CORS bug entirely.)
  - **Protocol version pinned** to the iroh 1.0.3 family (`iroh-relay 1.0.3`):
    frame tags, varint encoding, handshake, and datagram framing must match
    the client version it serves.
- Stack: Cloudflare Workers + Durable Objects + TypeScript; wrangler; optional
  vitest for protocol unit tests; a small consumer crate (or the Spectre
  Pocket repo) for the client-side `RelayMode::Custom` validation.

## Decisions so far

<!-- one line per closed ticket -->

- [W1 · Relay protocol wire format](tickets/W1-relay-protocol-wire-format.md) —
  closed: spec in `research/relay-protocol.md` (v2, verified against 1.0.3
  source + PoC). All relay traffic is WS in 1.0.3 (QUIC = QAD only); batches
  forwarded unchanged; open relays still verify ClientAuth signatures;
  duplicate ids → active/inactive + Status frames.
- [W2 · Durable Object relay hub](tickets/W2-durable-object-relay-hub.md) —
  closed: hub DO + Hibernation built and verified. 14 raw-WS loopback tests,
  real iroh-relay 1.0.3 client e2e, and a Chromium browser check all pass;
  A→B forward p50=0.40ms p99=2.29ms locally. Key fixes: attachment
  deserialize-copy bug, sender-vs-dst key, postcard serde_bytes ClientAuth.
  (`src/`, tests in `test/`, `client-probe/`.)
- [W3 · Client config surface](tickets/W3-client-config-surface.md) —
  closed: `RelayMode::Custom(RelayMap)` is the surface; relay URL from env
  (native) / build-time const (wasm). `consumer/` crate: two real iroh
  1.0.3 docs endpoints made the Worker their home relay, the share ticket
  embeds the Worker relay URL, and a doc entry synced A→B through the relay
  end-to-end (live `InsertRemote`).
- [W4 · Does a custom relay change the S7 dial outcome?](tickets/W4-custom-relay-vs-s7-dial.md) —
  closed (partial): every controlled layer verified against the Worker relay
  (real client, browser WS, native docs engine 6/6, sub-ms forward). The
  decisive wasm-docs-vs-n0 comparison is blocked in this environment (n0:
  hickory DNS egress blocked; wasm: crates.io iroh 1.0.3 won't compile to
  wasm32 — unconditional hyper→tokio-net→mio in iroh-relay). Unblock list +
  harness scaffolded in `consumer-wasm/`; attempt log in
  `research/w4-attempt-log.md`. Verdict pending wasm leg, not evidence of a
  worker-relay problem.

## Not yet specified

All four v1 tickets (W1–W4) are closed. The destination is implemented and
verified locally: `wrangler dev` + hub DO serve the iroh relay v2 protocol,
validated by codec/loopback/vitest/browser/real-client/real-docs-engine
tests. Remaining wrinkle: W4's wasm-vs-n0 S7 comparison is environment- and
packaging-blocked (see ticket + `research/w4-attempt-log.md`); the deploy
step (`wrangler deploy` to workers.dev) for a wider live test is not yet
done.

~~- [W1 · Relay protocol wire format](tickets/W1-relay-protocol-wire-format.md) —
  open. Document the frame layer + handshake from `iroh-relay 1.0.3`
  (`src/protos/{common,handshake,relay,streams}.rs`) so the TS server can be
  written against a spec, not guesswork.~~ closed
~~- [W2 · Durable Object relay hub](tickets/W2-durable-object-relay-hub.md) —
  open (blocked by W1). One DO holding the node_id → WebSocket map;
  accept/forward datagrams, disconnect cleanup (`EndpointGone`), ping/pong
  keepalive, connection + message-size limits.~~ closed
~~- [W3 · Client config surface](tickets/W3-client-config-surface.md) —
  open. How a consumer app points at the Worker relay (`RelayMode::Custom`
  wiring, ticket embed, wasm build), validated against Spectre Pocket.~~ closed
~~- [W4 · Does a custom relay change the S7 dial outcome?](tickets/W4-custom-relay-vs-s7-dial.md) —
  open (blocked by W2, W3). Two browser tabs join through the Worker relay;
  watch `sync_peers` / `InsertRemote`. If the engine dial still fails, the
  problem is engine-level, not relay-level — decisive for the whole effort.~~ closed (partial)

## Out of scope

- Native QUIC/UDP relay traffic (Workers cannot host UDP; browser-only target).
- pkarr/DNS address discovery, relay discovery, DHT — none of it.
- Multi-region relay federation, auth, rate-limit billing, observability SaaS.
- The Spectre Pocket app itself — this repo is the general iroh component;
  Spectre Pocket is a consumer/validation vehicle only.
