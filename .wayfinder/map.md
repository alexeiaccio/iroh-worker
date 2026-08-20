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
  closed: **wasm leg verified 2026-08-18.** Browser-wasm docs sync (the S7
  surface) through the deployed Worker relay: both nodes connect, ticket
  embeds the relay URL, B's `sync_peers` lands (dial), and records sync live
  A→B; fresh joins **4/4** vs n0's S7 ~1-success baseline. Completed via
  Spectre Pocket's own wasm build (the earlier "crates.io won't compile"
  block applied only to a fresh build). Verdict: relay-specific. Log in
  `research/w4-attempt-log.md`.
- [W5 · Origin allowlist — relay only for *.accio.blue (+ localhost dev)](tickets/W5-origin-allowlist.md) —
  closed: `src/origin.ts` `isAllowedOrigin` gates both `/relay` and `/ping` in
  `src/worker.ts`. No Origin → allow (native); `accio.blue`/`*.accio.blue` +
  loopback hosts → allow; else 403. `/ping` echoes the allowed origin in ACAO
  (was `*`) so browser net_report works. Browser-enforced guardrail, not auth.
  Tests: `test/origin.test.ts` + loopback origin cases.
- [W6 · Fix DO alarm dispatch — keepalive Ping + GC never ran](tickets/W6-alarm-dispatch-fix.md) —
  closed: the alarm handler was a bare `Effect.gen` value; the alchemy bridge
  dispatches handlers as callables and `instance.alarm!(alarmInfo)` threw
  (`EffectPrimitive is not a function`), so `setAlarm` persisted but the alarm
  never ran — local dev AND deployed Worker. One-line fix: `Effect.fn`. Loopback
  `server keepalive Ping` now PASSES; suite 15/15. The map's keepalive/GC
  follow-up is resolved at the code level (deploy to confirm in prod).
- **Prod confirmed 2026-08-19:** deployed `--stage prod`; live checks on
  `relay0.iroh.accio.blue` pass — origin gate (/ping 200/403 + ACAO echo, WS
  open/403), native handshake, and the **server keepalive Ping now arrives in
  prod** (was the original gap; connection stays alive after pong).
- [W7 · Verify DO hibernation lifecycle in production](tickets/W7-hibernation-lifecycle-verification.md) —
  closed: deployed hub verified live (probe harness `test/w7-verify.mjs`) —
  dead-client GC fires (ping 5.6 s, close 10.99 s, 1001 `pong timeout`),
  establish timeout fires (30.1 s, 1001), alarm continuity holds (300 s idle,
  15 pings/client, zero gaps), and the eviction boundary rehydrates (post-120 s
  eviction window: forward + EndpointGone work on reconnect). No config changes
  needed. Note: alarms prevent hibernation, so the DO stays resident while any
  socket is attached — the price of server keepalive (W6), a deliberate trade.
  **All seven v1 tickets closed; destination reached.**

## Not yet specified

Open follow-ups (post-v1, non-blocking):

- ~~**Production keepalive/GC gap (2026-08-18).** The relay's alarm-driven server
  keepalive `Ping` and dead-client GC work on local `wrangler dev` but do not
  fire against the deployed Worker (no server Ping within 25s on a live WS).
  Not on the sync path — real clients keep the link alive with their own Pings,
  which the relay echoes (loopback #8 PASS) — but it means the deployed hub
  won't proactively reap dead connections. Investigate the `state.storage
  .setAlarm`/`alarm` wiring through the alchemy DO wrapper in production.~~ →
  **resolved 2026-08-18 (W6):** root cause was `alarm` being a bare
  `Effect.gen` in `src/hub.ts` — the alchemy bridge dispatches handlers as
  callables and threw before the handler ran. Fixed with `Effect.fn`; loopback
  keepalive test now passes. **Prod confirmed 2026-08-19** after `--stage prod`
  deploy: the server keepalive Ping now arrives on the deployed Worker.

All seven v1 tickets (W1–W7) are closed; the destination is implemented,
verified in production, and deployed. Highlights:
- Loopback suite against the **deployed** relay: handshake ±, datagram + batch,
  unknown-dst, self, **EndpointGone** (fixed + verified in prod), client
  Ping/Pong, plus native/client/browser layers.
- **W4 wasm leg (2026-08-18): browser-wasm docs sync verified through the
  deployed relay** — the S7 surface. See W4 ticket + `research/w4-attempt-log.md`.
- **W7 hibernation lifecycle (2026-08-20): dead-client GC, establish timeout,
  alarm continuity, and the eviction boundary all verified against the deployed
  hub** — `test/w7-verify.mjs` (see W7 ticket + resolution). The map is fully
  resolved; nothing is left to decide before someone runs the relay for real.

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
~~- [W7 · Verify DO hibernation lifecycle in production](tickets/W7-hibernation-lifecycle-verification.md) —
  open (blocked by W6). W6 fixed alarm dispatch (keepalive Ping fires in prod).
  Verify dead-client GC (pong timeout), rehydration of the hub index after a
  real isolate eviction, and alarm continuity across hibernation. Hibernation is
  automatic via the Hibernation API (no config toggle); the question is whether
  behavior holds under real production eviction.~~ closed

## Out of scope

- Native QUIC/UDP relay traffic (Workers cannot host UDP; browser-only target).
- pkarr/DNS address discovery, relay discovery, DHT — none of it.
- Multi-region relay federation, auth, rate-limit billing, observability SaaS.
- The Spectre Pocket app itself — this repo is the general iroh component;
  Spectre Pocket is a consumer/validation vehicle only.
- Server-keepalive cost tuning (W7 finding: the always-on 5 s alarm keeps the DO
  resident while sockets are attached; a client-driven-pings-only variant would
  let it hibernate). Deferred: an optimization past the v1 destination, for a
  fresh effort if the relay goes into real multi-tenant use.
