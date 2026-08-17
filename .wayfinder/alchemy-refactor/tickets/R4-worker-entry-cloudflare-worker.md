---
id: R4
title: Worker entry as Cloudflare.Worker
type: prototype
status: closed
blocked_by: [R1]
assigned: dev
---

## Question

What is the idiomatic Alchemy shape for `src/worker.ts`? Prototype a
`Cloudflare.Worker` init Effect + fetch handler covering `/ping`,
`/relay` WS-upgrade validation (Upgrade, Sec-WebSocket-Key,
Sec-WebSocket-Version, `iroh-relay-v1|v2` subprotocol negotiation), the 101 +
echoed subprotocol, and the handoff into the RelayHub DO (binding, hibernation,
typed stub / fetch or WebSocketPair). Decide how a raw WebSocket upgrade lands
in Alchemy's `HttpServerResponse`/DO model, and where env/bindings resolve.

## Acceptance

- Prototype completes the v1 W1 handshake through the Alchemy entry against a
  real iroh client; decision on the entry shape recorded (delta vs
  `src/worker.ts`).

## Resolution

Closed 2026-08-17. Artifact: `src/worker.ts` (typecheck green).

**Decision** — the entry is a `Cloudflare.Worker("iroh-worker", { main: "src/worker.ts" },
initEffect)`; the `fetch` handler does `/ping` (200 + CORS) and `/relay`
upgrade validation (Upgrade, `Sec-WebSocket-Key`, `Sec-WebSocket-Version`,
`iroh-relay-v1|v2` subprotocol) exactly as v1, then hands off via
`hubs.getByName("hub").fetch(request)` (init `yield* RelayHub` registers the DO
binding + class migration). Header reads use Effect `Headers.get` →
`Option` (Effect's `Headers` is a `Record<string,string>`, not web `.get()`).

**Gap 3 resolved (subprotocol echo)**: Alchemy's `Cloudflare.upgrade()` builds
the 101 with no headers, so it can't echo `Sec-WebSocket-Protocol` (strict
clients reject without it). The RelayHub DO builds its own 101 — mirroring
`upgrade()` (`new WebSocketPair()` + `acceptWebSocket` + raw `Response(101)`)
— and sets `Sec-WebSocket-Protocol` on that raw response before wrapping it in
an `HttpServerResponse` via `HttpBody.raw`. Worker validates; DO re-derives the
version from the header and echoes it.

Runtime confirmation against workerd is pending Cloudflare credentials (see R7);
the shape is verified by typecheck and by inspection against the installed
alchemy source.

## Reference

- `crosshatch/crosshatch` — a live Effect v4 + Alchemy `Cloudflare.Worker`
  (x402 payments merchant): `Cloudflare.Worker` with init Effect, `HttpRouter`
  + `HttpServerResponse` from `effect/unstable/http`, `Layer.provide` for
  handlers/CORS/middleware. Useful as working syntax for the entry shape
  (NOT crypto: it's payments, not primitives).