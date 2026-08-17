---
id: R1
title: Alchemy & Effect v4 grounding research
type: research
status: closed
blocked_by: []
assigned: research subagent
---

## Question

What does Effect v4 (RC line) + Effect Alchemy (the `alchemy` package)
actually provide for this worker today? Pin exact package names and versions,
stable vs `effect/unstable/*` imports, and the idioms this effort builds on:

- `Cloudflare.Worker`: init Effect + fetch handler; how a raw WebSocket upgrade
  (`/relay`), the 101 + echoed subprotocol, and the `/ping` probe map onto it.
- `Cloudflare.DurableObject`: two-phase init, per-instance state + storage,
  hibernation WS lifecycle (message/close/error) and `alarm` in the outer/inner
  shape, and typed RPC (schemaless bridge) for the internal hub handoff.
- Deploy pipeline: does Alchemy replace wrangler.toml (plan/deploy phases,
  rolldown bundling, DO class migrations)?
- Testing story: vitest (`@effect/vitest`?) against DOs and WebSockets.

Produce a reference doc — this effort's `research/relay-protocol.md` — that
R2–R7 hang off. Ground it in primary sources (alchemy.run docs, the Effect v4
beta→RC release material and MIGRATION.md, compatibility notes), and note
gaps/risks (Effect v4 still on the RC line; Alchemy surface in flux).

## Acceptance

- Reference doc `research/alchemy-effect-v4.md` with version pins, the exact
  import surface used, the deploy model, the test story, and a risk list.
- Everything later tickets cite has a link or code excerpt in that doc.

## Resolution

Closed 2026-08-17 by research subagent. Grounding doc written at
`research/alchemy-effect-v4.md`: pins effect@4.0.0-rc.110 (rc tag; `latest`
still v3), alchemy@2.0.0-beta.72, @effect/tsgo@0.36.5, @effect/vitest rc.110,
TS 7.0.2 + oxlint 1.78.0; maps the Worker/DO two-phase idioms, hibernation WS
lifecycle, schemaless typed RPC, and the plan/deploy/dev model that replaces
wrangler.toml; documents the test story (alchemy/Test + @effect/vitest) and a
risk list. Key open question handed to R4: `Cloudflare.upgrade()` cannot echo
the relay's required Sec-WebSocket-Protocol header (no headers arg) — the v1
worker re-wraps the response to set it, the Alchemy equivalent is unverified.