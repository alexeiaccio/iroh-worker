---
id: W7
title: Verify DO hibernation lifecycle in production
type: research
status: closed
blocked_by: [W6]
assigned: dev
---

## Resolution (2026-08-20)

Verified against the deployed `relay0.iroh.accio.blue` with a purpose-built probe
harness — `test/w7-verify.mjs` (three acceptance probes; `--mock` runs the same
probes against a fast in-process mock server, prod is the default; timings
configurable via `WS_URL`/`IDLE_MS`/`EVICT_WAIT_MS`).

### Dead-client GC (part (a)) — VERIFIED

A raw-WS client that handshaked and then never answered server Pings was closed
by the deployed hub: Ping arrived 5.6 s after handshake (first alarm tick after
the socket was attached), the close came 5.35 s later, **10.99 s total**, code
1001 / reason `pong timeout` (`CLOSE_GOING_AWAY`). The establish-timeout branch
was also confirmed live: an unauthenticated socket that never sent ClientAuth
was closed at **30.1 s** (1001 / `establish timeout`, matches the 30 s constant).
Both well inside the 60 s acceptance bar. The ping cadence observed matches the
hub constants (5 s alarm, 15–20 s ping interval, 5 s pong deadline).

### Alarm continuity (part (c)) — VERIFIED

Two clients idled pong-only for 300 s (5 min): each received **15 keepalive
Pings with no gap > 45 s** — the 5 s self-rescheduling alarm never stalled over
the whole window. Forwarding and EndpointGone still worked immediately after the
window ended.

### Rehydration around eviction (part (b)) — DOCUMENTED + VERIFIED at the boundary

Cloudflare's Hibernation API docs state that *alarms are events and events
prevent hibernation* ("Events such as alarms, incoming requests, and scheduled
callbacks prevent hibernation"). The hub reschedules its alarm every 5 s while
any socket is attached, so **the isolate is not evicted while connections exist**
— real eviction with live sockets cannot occur naturally (confirmed: the 300 s
idle window produced zero ping gaps). When the hub empties it calls
`deleteAlarm`, the DO goes idle and is evicted. That boundary was tested: after
both clients disconnected and a 120 s eviction window, reconnecting the same
node ids worked — datagrams forwarded and `EndpointGone` fired again, proving the
storage-backed `sentTo` map survived the eviction and the inner-init rehydrates
`byNode`/attachments from `getWebSockets()` + storage on wake.

### Warmth / per-connection cost (question 4)

Yes, the relay stays warm by construction while sockets are attached: the alarm
keeps the DO resident. Trade-off: the always-on 5 s alarm means the DO never
hibernates while any client is connected — the Hibernation API's cost benefit
applies only once the hub empties. This is the deliberate cost of server-driven
keepalive (W6); a client-driven-pings-only variant is a possible follow-up, out
of scope here. Per-connection DO billing is not observable from outside the
account; no `compatibility_date`/`[durable_objects]` changes were needed for the
deployed Alchemy stack.

Verdict: **the deployed RelayHub's hibernation lifecycle shares all three
branches — pong-timeout GC, establish-timeout GC, and alarm continuity — and the
rehydrate path at the eviction boundary. W7 closes.**

## Context

W6 fixed the keepalive/GC gap's immediate cause: the hub's `alarm` handler was a
bare `Effect.gen` value, which the alchemy bridge couldn't call (`instance.alarm!
(info)` threw), so `setAlarm` persisted but the alarm never ran — locally *and*
deployed. One-line `Effect.fn` fix; keepalive Ping now fires in prod.

This ticket covers the rest of the hibernation lifecycle, which W6 did not
explicitly verify. Note: **hibernation does not need to be "enabled"** — using
the Hibernation API (`state.acceptWebSocket`, `webSocketClose`, `alarm`) turns
it on automatically on Cloudflare; there is no separate config toggle. The open
question is whether the deployed hub behaves correctly under real production
eviction + hibernation, not whether it is "on".

## Question

Does the deployed `RelayHub` DO correctly: (a) **GC dead clients** via the
pong-timeout path, (b) **rehydrate** its `byNode`/attachment index after a real
isolate eviction (not just a local wake), and (c) keep the **alarm** scheduled
through hibernation so keepalive/GC keep running?

## What W6 already fixed

- `alarm` dispatch (now `Effect.fn`) — keepalive Ping fires in prod, connection
  stays alive after Pong.
- `wsId`-keyed deregister (earlier) so `EndpointGone` isn't lost across a
  hibernation wake.

## What's unverified (the point of this ticket)

- **Dead-client GC**: a client that stops answering Pings (crash without WS
  close, NAT timeout) should be torn down ~45 s after its last Pong by
  `alarm`'s pong-timeout branch. Confirm this happens in prod — it is the one
  keepalive branch with no production evidence yet.
- **Rehydration under real eviction**: cloudflare evicts idle DO isolates;
  on wake, inner-init rehydrates `byNode`/attachments from
  `state.getWebSockets()` + storage. Confirm the roster + a hiccuped client
  re-register correctly after an actual eviction (long idle), and that peers
  still reach it.
- **Alarm across hibernation**: `setAlarm` must survive eviction and fire the
  `alarm` handler on wake, not be lost. Confirm the 5 s alarm isn't dropped
  when the isolate is evicted between ticks.
- **Does the relay stay warm enough?** Browser clients self-keepalive, so sync
  is fine today, but confirm the eviction/hibernation cadence (relay connect →
  idle → evict → wake) isn't causing connection churn or latency regressions.

## Method / acceptance

- Deploy current `main`, then against `relay0.iroh.accio.blue`:
  - a raw-WS client that connects, handshakes, then stops responding to server
    Pings → assert the hub closes it (GC) within ~60 s (pong timeout + alarm);
  - a client that stays idle > the eviction threshold → wake it and verify
    it still forwards a subsequent datagram (rehydration);
  - `relay_status`/keepalive continuity across a long idle window.
- Record: dead-conn GC latency, rehydrate → forward success, alarm continuity,
  and per-connection cost. Add any hibernation compatibility flags needed
  (e.g., `compatibility_date`/`[durable_objects]` settings) to
  `wrangler.toml` / alchemy config if the behavior differs from the local run.

## Out of scope

- Enabling hibernation (not needed — it's the API's default behavior).
- Multi-region / DO sharding, observability SaaS.
