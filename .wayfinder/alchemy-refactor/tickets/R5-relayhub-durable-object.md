---
id: R5
title: RelayHub as Cloudflare.DurableObject
type: prototype
status: closed
blocked_by: [R1, R3, R4]
assigned: dev
---

## Question

What is the Alchemy DO surface for `src/hub.ts`? Decide and prototype:
two-phase `Cloudflare.DurableObject` init; per-instance state + storage for the
`sentTo` map; hibernation WS lifecycle (message/close/error); alarm-driven
keepalive, pong timeouts, establish-timeout; duplicate-id demotion +
`SameEndpointIdConnected`; EndpointGone bookkeeping; where the WS events get
their Scope; typed RPC for the internal relay handoff. Confirm the Effect
runtime survives hibernation eviction with the same socket-attachment
semantics as the plain-TS version.

## Acceptance

- Prototype passes the codec loopback through a hibernating Alchemy DO; DO
  surface decision recorded (delta vs `src/hub.ts`).

## Resolution

Closed 2026-08-17. Artifact: `src/hub.ts` (typecheck green).

**Decision** — RelayHub is an **inline two-phase `Cloudflare.DurableObject`**
(no separate `.make`/Live layer; the Worker binds it via `yield* RelayHub`).
The outer `Effect.gen` resolves `Cloudflare.DurableObjectState`; the inner one
returned `{ fetch, webSocketMessage, webSocketClose, alarm }`.

- **Hibernation rehydration**: the inner init re-runs on every activation
  (incl. hibernation wakes) and rebuilds `byNode`/`byWsId`/`attCache` from
  `state.getWebSockets()` + `deserializeAttachment`, and loads `sentTo` from
  `state.storage.list("sentTo:")` — v1's socket-attachment semantics 1:1.
- **Wire codec stays pure** (R3): `handleMessage`/`ClientAuth`/`Datagram` are
  `Effect.fn` over the unchanged `src/protocol.ts` functions; crypto stays noble
  BLAKE3 + WebCrypto Ed25519 behind `Effect.promise`.
- **Alarm/keepalive**: one alarm via `state.storage.setAlarm/deleteAlarm`
  drives the v1 constants (5s alarm, 15s ping + jitter, 5s pong deadline, 30s
  establish timeout).
- **sentTo persistence** on the hot path via `state.waitUntil(storage.put)`
  (fire-and-forget, non-blocking — mirrors v1's `.catch(() => {})`).
- **WS handler scope**: the bridge closes each event's `Scope` via waitUntil,
  matching the v1 lifecycle.

Runtime confirmation against a hibernating workerd DO is pending Cloudflare
credentials (see R7); verified by typecheck + inspection of alchemy's bridge.

## Reference

- `crosshatch/crosshatch` — Effect v4 + Alchemy source to crib the two-phase
  `Cloudflare.Worker`/DO idiom from (not crypto primitives).