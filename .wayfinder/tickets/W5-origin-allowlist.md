---
id: W5
title: Origin allowlist — relay only for *.accio.blue (+ localhost dev)
type: task
status: closed
blocked_by: []
assigned: dev
---

## Question

The deployed relay (`relay0.iroh.accio.blue`) is a public Worker — any website
could point a browser iroh app at it and use its bandwidth. Restrict browser
use to origins we control: `*.accio.blue` (incl. the apex), plus loopback
origins for local development. Native iroh clients (Rust `RelayMode::Custom`)
send no `Origin` header and must stay accepted — blocking them would break the
`consumer/` crate.

## Resolution

Added `src/origin.ts` (`isAllowedOrigin`) gating both the `/relay` WS upgrade
and `/ping` in `src/worker.ts`:

- no `Origin` header → allow (native clients).
- host = `accio.blue` or `*.accio.blue` → allow (deployment).
- host ∈ {`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`} → allow (dev).
- anything else (foreign sites, literal `"null"` origin, garbage) → 403.
- `/ping` additionally echoes the allowed origin in `Access-Control-Allow-Origin`
  (was `*`) so browser net_report probes from our origins still work; native
  probes (no Origin) get 200 without ACAO.

Verified: vitest `test/origin.test.ts` (pure logic, no dev server) + new
`testOriginAllowlist` loopback cases (allowed/localhost upgrades pass, foreign
`/relay` + `/ping` → 403, ACAO echo). Existing loopback suite still green —
`ws` sends no Origin by default, and the Origin-less `/ping` fetch now asserts
no ACAO instead of `*`.

Caveat recorded: this is a browser-enforced guardrail, **not authentication** —
a non-browser client can spoof `Origin`. Any future auth (tokens, signed
URLs) is a separate ticket.
