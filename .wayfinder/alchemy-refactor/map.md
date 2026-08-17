# iroh-worker relay → Effect v4 + Alchemy — Wayfinder Map

> Map issue · local markdown tracker · label: `wayfinder:map`
> Tracking conventions: see `../README.md` in this tracker. Tickets live in `tickets/`.

## Destination

The **iroh-worker relay** — Worker entry (`src/worker.ts`), RelayHub DO
(`src/hub.ts`), protocol codec (`src/protocol.ts`), and their tests — refactored
in place from plain TypeScript to **Effect v4 (RC line)** + **Effect Alchemy**
(the `alchemy` package), with **@effect/tsgo** as the type-checker/LSP.
Deliverable: the same relay, behavior-parity proven — identical wire bytes,
same `wss://<worker>/relay` endpoint + `/ping`, latency within noise, two-browser
E2E — against the v1 plain-TS relay, which must first be proven end-to-end
(v1 *W4 · Does a custom relay change the S7 dial outcome?*) before the relay
logic is touched.

## Notes

- Domain: Cloudflare Workers/Durable Objects, Effect v4 (RC), Effect Alchemy,
  @effect/tsgo. Wire protocol frozen at iroh-relay 1.0.3 — see v1's
  `.wayfinder/research/relay-protocol.md` (same repo, effort above this one).
- Scope decisions already made (2026-08-17):
  - **Alchemy = Effect's Cloudflare framework** — `alchemy` /
    `alchemy/Cloudflare`: `Cloudflare.Worker`, `Cloudflare.DurableObject`
    two-phase init, typed RPC.
  - **Wait for v1 proof**: the in-place refactor (R6) blocks on v1
    *W4 · Does a custom relay change the S7 dial outcome?* (two-browser E2E
    over the relay). Prototype tickets R3–R5 are throwaway spikes — do not
    modify `src/` while v1 is in flight.
  - **Full behavior parity** is the bar: same wire behavior, latency within
    noise, browser E2E recheck. No protocol or feature creep.
  - **Effect v4 only** — no Effect v3; **effect-tsgo**, not `tsc` and not the
    stock preview provider `tsgo`, as the compiler/LSP.
- This map carries execution: once the shapes are decided (R3–R5) and W4
  closes, the refactor is executed inside the map (R6) and parity-gated (R7),
  rather than handed off at the first resolved decision.
- Skills to consult per ticket: /research (R1), /tdd + /implement (R2, R6),
  /prototype + /grilling + /domain-modeling (R3–R5, R7). Cloudflare platform
  facts via the cloudflare skill.
- Reference implementation on the target stack (Effect v4 + Alchemy
  `Cloudflare.Worker`, `effect/unstable/http` router, Layers): the x402
  payments toolkit `crosshatch/crosshatch`. It is NOT a crypto-primitives
  source — the relay's BLAKE3 derive-key + Ed25519 verify stays
  `@noble`/WebCrypto behind a service (see R3).
- Why the relay is TS (recorded 2026-08-17): the wasm consumer *is* the iroh
  library (browser can't run Rust; no JS port). The relay is only a
  codec + connection hub — no sync engine, no QUIC, no pkarr — so it needs none
  of that and runs natively on Cloudflare's first-class JS runtime. workers-rs
  (Rust→wasm) was a v1 alternative and the PoC used it; we chose TS. This TS
  premise is exactly why an Effect v4 refactor (v2) is the right modernization
  — a workers-rs relay would be a Rust refactor instead.
- Status of the v1 effort (sibling map at the repo root): W1–W4 all closed
  (2026-08-17). v1 relay implemented + verified (codec/loopback/vitest/
  browser/real-client/real-docs-engine). W4 verdict is **partial**: every
  controlled layer passes through the worker relay, but the decisive
  wasm-docs-vs-n0 S7 comparison is blocked in this environment (n0 DNS egress;
  crates.io iroh 1.0.3 wasm32 build fails on hyper→tokio-net→mio). See
  `../research/w4-attempt-log.md` + `../tickets/W4-*`. R6's "wait for v1
  proof" gate can treat the relay logic as proven at every layer testable
  here; the wasm-leg unblock is the only open thread.

## Decisions so far

<!-- one line per closed ticket -->
- [R1 · Alchemy & Effect v4 grounding research](tickets/R1-alchemy-effect-v4-grounding.md) — closed: pins effect 4.0.0-rc.110 + alchemy 2.0.0-beta.72 + @effect/tsgo 0.36.5 and maps Worker/DO two-phase, hibernation WS, typed RPC, and the plan/deploy/dev model that replaces wrangler.toml — see research/alchemy-effect-v4.md; R4 inherits the one open question: Cloudflare.upgrade() can't echo the required relay subprotocol header.
- [R2 · @effect/tsgo adoption](tickets/R2-effect-tsgo-adoption.md) — closed: @effect/tsgo 0.36.5 + native typescript 7.0.2 + oxlint (effecttsgo presets) installed; tsconfig language-service plugin added; `npm run typecheck` + `npm run lint` green; native `tsc` patched to effect-tsgo. Verdict: adopt as type-checker/LSP.
- [R3 · Protocol codec shape](tickets/R3-protocol-codec-shape.md) — closed: wire codec stays a **pure functional module**, not Effect Schema (positional binary, frozen spec, per-frame hot path; see prototypes/R3-codec-shape.md). `src/protocol.ts` ported byte-identical; crypto stays noble BLAKE3 + WebCrypto Ed25519. Effect used at Worker/DO boundaries, not on the wire.
- [R4 · Worker entry as Cloudflare.Worker](tickets/R4-worker-entry-cloudflare-worker.md) — closed: `Cloudflare.Worker` entry (init + fetch), /ping + /relay validation, DO handoff via `hubs.getByName("hub").fetch(request)`. Gap 3 solved by building the 101 in the DO and echoing `Sec-WebSocket-Protocol` (Alchemy's `upgrade()` can't). Header reads via Effect `Headers`.
- [R5 · RelayHub as Cloudflare.DurableObject](tickets/R5-relayhub-durable-object.md) — closed: inline two-phase DO; hibernation rehydration from `getWebSockets()`+storage (v1 attachment semantics 1:1), alarm keepalive via `setAlarm`, hot-path `sentTo` via `waitUntil`, pure codec on the wire.
- [R6 · Execute the refactor](tickets/R6-execute-refactor.md) — closed: src/{protocol,hub,worker}.ts + alchemy.run.ts Stack + scripts all on Effect v4 rc.110 + Alchemy 2.0.0-beta.72 + tsgo. Typecheck green, codec 28/28. `alchemy dev`/`deploy` need a Cloudflare auth profile — blocked in this env.
- [R7 · Full behavior parity gate](tickets/R7-full-behavior-parity-gate.md) — closed (partial): codec parity PASS (28/28, byte-identical); loopback/latency/E2E blocked on Cloudflare credentials (same class as v1 W4), unblock list recorded.

## Not yet specified

- Runtime validation of the Alchemy refactor over workerd (loopback, latency,
  browser E2E, subprotocol-echo proof) — blocked on Cloudflare credentials in
  this environment (see R7 unblock list). Graduates when a credentialed env
  runs `bun alchemy dev`.
- Migrating the test harness to `@effect/vitest` (Effect-native `it.effect`
  tests) over the pure codec — tests currently stay plain vitest + `ws`
  client; optional polish, not a decision the current map resolves.
- Effect v4 rc-bump cadence (single version line; treat rc churn as a
  deliberate upgrade step) — pinned at rc.110; re-evaluate as releases land.
- v1's open S7 wasm-docs-vs-n0 leg (`consumer-wasm/` + W4 unblock list) —
  belongs to the v1 effort, but the same credentialed env unblocks both.

## Out of scope

- Any wire-protocol or feature change — frozen at iroh-relay 1.0.3 (v1 W1).
- Consumer/client-side config surface and the wasm client — v1 W3/W4 territory,
  not re-architected here.
- Multi-Worker / split-DO topology — the single hub DO shape is preserved.
- Effect v3 — the destination is v4 only.
- Dropping noble BLAKE3 if it would break handshake parity.