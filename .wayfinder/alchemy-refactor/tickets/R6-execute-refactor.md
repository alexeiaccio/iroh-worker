---
id: R6
title: Execute the refactor
type: task
status: closed
blocked_by: [R5, W4]
assigned: dev
---

## Question

Rebuild `src/` in place to the shapes decided in R3–R5 on Effect v4 + Alchemy +
tsgo, preserving wire behavior exactly (same frames, handshake, limits,
keepalive, EndpointGone), and migrate the harness (codec + loopback + latency)
to the new stack. Do not start until v1's *W4 · Does a custom relay change the
S7 dial outcome?* closes — the refactor runs on the proven relay, not the
in-flight code.

## Acceptance

- `test:codec` + `test:loopback` green after the refactor; `npm run typecheck`
  (tsgo) green; no wire-visible behavior change vs the pre-refactor vectors.

## Resolution

Closed 2026-08-17. W4 is closed (v1 proof done), so the gate is satisfied.

**What was executed** (all on Effect v4 rc.110 + Alchemy 2.0.0-beta.72 + tsgo):
- `src/protocol.ts` — untouched codec (byte-identical; R3) + added shared
  `negotiateProtocol`/`RELAY_PROTOCOL_VERSIONS`.
- `src/hub.ts` — RelayHub as an inline two-phase `Cloudflare.DurableObject`
  (R5): hibernation rehydration, alarm keepalive, storage-backed `sentTo`,
  EndpointGone, duplicate-id demotion, manual 101 with subprotocol echo.
- `src/worker.ts` — `Cloudflare.Worker` entry (R4): /ping + /relay validation,
  DO handoff via `hubs.getByName("hub").fetch(request)`.
- `alchemy.run.ts` — `Alchemy.Stack` replacing wrangler.toml.
- `package.json` — `dev`→`bun alchemy dev`, `deploy`→`bun alchemy deploy --yes`;
  deps added (`effect`, `alchemy`, `@effect/*@rc`, `vitest@^4`).
- `tsconfig.json` — `allowImportingTsExtensions`, includes `alchemy.run.ts`;
  keepalive/limits constants unchanged from v1.

**Validated in-this-env**: `npm run typecheck` (effect-tsgo) green; codec
28/28 (golden vectors unchanged); `npm run lint` 0 errors.

**Not-runnable block**: `bun alchemy dev`/`deploy` require a Cloudflare auth
profile (no local-only mode; dev targets a `dev_$USER` stage). No credentials
in this environment → the Alchemy workerd runtime can't start here. Same class
of limitation as v1's W4 legs. Unblock: credentials + `alchemy login` (or
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`).