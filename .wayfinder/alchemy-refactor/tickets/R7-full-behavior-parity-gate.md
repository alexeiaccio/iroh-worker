---
id: R7
title: Full behavior parity gate
type: grilling
status: closed
blocked_by: [R6]
assigned: dev
---

## Question

Does the refactored worker meet the user-set bar of **full behavior parity**?
Run the parity suite against the pre-refactor baseline captured before R6:
codec unit vectors, loopback with a real iroh-relay client, latency probe
(p50/p99 within noise), and the two-browser E2E recheck. Sign off parity, or
chase each deviation until it is fixed or documented as a tradeoff.

## Acceptance

- Parity signed off and recorded; any deviations triaged (parity-blocker vs
  documented tradeoff).

## Resolution

Closed 2026-08-17 — **partial parity** (codec-level PASS; end-to-end blocked),
recorded honestly like v1's W4.

**Codec parity — PASS.** `test/codec.test.ts` golden vectors: 28/28 under the
new toolchain. `src/protocol.ts` is ported byte-identical (R3 decision), so wire
bytes are preserved by construction; verified by the unchanged vectors.

**End-to-end parity — BLOCKED (environment).** The parity suite needs the
Alchemy relay reachable:
- `bun alchemy dev` cannot start here — no Cloudflare auth profile (no
  local-only mode; dev targets a `dev_$USER` stage). 
- Therefore loopback (`test/loopback.mjs`), latency (`test/latency.mjs`
  p50/p99 within noise of the v1 baseline: A→B p50 0.40ms / p99 2.29ms), and the
  two-browser E2E recheck cannot run against the refactored relay.

**Unblock list (for a credentialed environment):**
1. `bun alchemy login` (or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`).
2. `bun alchemy dev` → point `WS_URL=ws://127.0.0.1:1337` (alchemy dev default)
   at `test/loopback.mjs` and `test/latency.mjs`; confirm the full loopback
   suite + latency within noise of the v1 baseline.
3. Confirm the 101 echoes `Sec-WebSocket-Protocol` (Gap 3) against a real
   iroh-relay 1.0.3 client and a Chromium `WebSocket` (the v1
   `test/browser.html` harness).
4. Two-browser docs-sync E2E recheck (per v1 `consumer/` and, for the wasm leg,
   the `consumer-wasm/` harness + W4 unblock list).

**Bottom line**: the refactor is decision-complete and codec-parity-proven;
end-to-end parity over the Alchemy runtime is contingent on credentials the
environment doesn't provide — a documented block, not a parity failure.