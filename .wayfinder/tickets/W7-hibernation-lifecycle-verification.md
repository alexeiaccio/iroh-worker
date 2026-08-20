---
id: W7
title: Verify DO hibernation lifecycle in production
type: research
status: open
blocked_by: [W6]
assigned: dev
---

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
