---
id: W6
title: Fix DO alarm dispatch — keepalive Ping + dead-client GC never ran
type: task
status: closed
blocked_by: []
assigned: dev
---

## Question

The map's open keepalive/GC follow-up: the alarm-driven server keepalive
`Ping` and dead-client GC "work on local wrangler dev but do not fire against
the deployed Worker (no server Ping within 25s on a live WS)". `setAlarm`
persisted (verified via `getAlarm`), but the `alarm` handler never executed —
in the alchemy dev (workerd local) environment AND therefore in production.

## Root cause

`src/hub.ts` returned `alarm` as a **bare `Effect.gen` value**, while the
alchemy DO bridge dispatches handlers as **functions**: it calls
`instance.alarm!(alarmInfo)`. Calling an `Effect.gen` value invokes the Effect
primitive directly and throws (`'alarm' is an instance of EffectPrimitive`),
so workerd's alarm delivery failed before the handler body ran. Every other
handler was already `Effect.fn` (callable → returns an Effect), which is what
the bridge expects — `fetch` is special-cased via `makeRequestEffect`,
`webSocketMessage`/`webSocketClose` are `Effect.fn`. `alarm` was the odd one
out. The v1 plain-TS relay never hit this because its DO exported `async
alarm()` directly; the v2 Effect port introduced the mismatch.

## Resolution

`Effect.gen` → `Effect.fn` for the `alarm` handler in `src/hub.ts` (one line).

Verified against `bun alchemy dev` (workerd local):
- `[alarm]` debug log appeared every 5s after the fix (absent before).
- Loopback `server keepalive Ping answered with Pong` now PASSES (previously
  hung waiting forever — the test's `while` loop blocked on `c.next()` without
  re-checking its deadline, so a silent no-ping server hung the whole suite).
- Full loopback suite: **15/15 PASS** (was hanging at test #8).

## Notes / remaining

- The loopback keepalive test still blocks on `c.next()` while the server
  doesn't ping; it now passes because the alarm fires. A belt-and-braces fix
  (per-`next()` timeout) is optional polish, not needed to run the suite.
- **Deploy confirmed 2026-08-19:** `bun alchemy deploy --yes --stage prod`
  (the stage flag matters — the default `dev_${USER}` collides on the custom
  domain). Live check on `relay0.iroh.accio.blue`: full handshake +
  server keepalive Ping within ~20s, connection stays alive after Pong — the
  original prod gap is closed.
