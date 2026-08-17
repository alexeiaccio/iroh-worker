# Alchemy + Effect v4 grounding — reference doc (R1)

> Research ticket R1 of the alchemy-refactor map. Grounding doc for tickets R2–R7.
> Status: closed 2026-08-17. Primary sources only; every claim below cites its source.
> Companion spec: `../research/relay-protocol.md` (v1 effort, wire format).

## Version pins (exact latest as of 2026-08-17)

All from npm registry dist-tags (`https://registry.npmjs.org/-/package/<pkg>/dist-tags`)
and package metadata, fetched 2026-08-17.

| Package | Dist-tag pin | Note |
|---|---|---|
| `effect` | **`4.0.0-rc.110`** (dist-tag `rc`; released 2026-08-17, GitHub release `effect@4.0.0-rc.110`) | `latest` tag is still **3.22.1** (v3) — install via `effect@4.0.0-rc.110` or `effect@rc`, **not** `effect@latest` |
| `alchemy` | **`2.0.0-beta.72`** (dist-tags `latest` and `next` both point here) | Docs recommend installing `alchemy@next`. Alchemy's own versioning is independent of Effect's; it is itself pre-1.0 |
| `@effect/tsgo` | **`0.36.5`** (own version line, not unified with effect) | Supported component pins shipped with it: TypeScript `7.0.2` / `7.1.0-dev.20260813.1`; Oxlint `1.77.0`/`1.78.0`; `oxlint-tsgolint@7.0.2001` (README "Supported Package Versions" table) |
| `@effect/vitest` | **`4.0.0-rc.110`** (dist-tag `rc`; unified with effect) | `latest` tag is `0.30.0` (v3-era) — must install `@effect/vitest@rc` to match `effect@rc` |
| `typescript` | **`7.0.2`** (`latest`) | TS 7 = the TS-Go native compiler line; `rc` = `7.0.1-rc`, `next` = `7.1.0-dev.20260816.1`. tsgo requires a native TS ≥ 7 install alongside it |
| `@typescript/native-preview` | `7.0.0-dev.20260707.2` (`latest`) | Alternative native-TS provider; tsgo accepts it via `--typescript-package` |
| `oxlint` | **`1.78.0`** | Also `1.77.0` supported by tsgo 0.36.5 |

Version-constraint facts:
- Alchemy's peer/workspace constraint on effect and the `@effect/*` runtime packages is
  `>=4.0.0-beta.105 || >=4.0.0` (npm metadata for `alchemy@2.0.0-beta.72`; repo `package.json` workspaces catalog) — i.e. any beta ≥ 105, any rc, or stable 4.x satisfies it.
- The alchemy docs' install command pins the docs-aligned set as
  `alchemy@next effect@<rc> @effect/platform-bun@<rc> @effect/platform-node@<rc>` (alchemy.run/getting-started). For this effort: Bun (recommended) or Node 22+.
- Everything Effect-ecosystem on the v4 line must be on the **same version** — single version number across all Effect packages, released together (MIGRATION.md "Versioning"). Mixing `effect@4.0.0-rc.110` with `@effect/vitest@0.30.0` is a version-line mismatch.

## Effect v4 quick tour

Primary source: `MIGRATION.md` at github.com/Effect-TS/effect (fetched from `main`, 2026-08-17; it notes "Effect v4 is currently in beta", API may change between beta/rc releases; the guide evolves). Blog posts on effect.website (40-beta launch, Feb→May recap) were unreachable from this environment — see Gaps.

- **Single version number**: all Effect ecosystem packages share one version and release together; v3-era independent versioning (effect@3.x, @effect/platform@0.x, …) is gone. If you use `effect@4.0.0-rc.110`, the matching SQL/platform packages are `@effect/sql-*@4.0.0-rc.110`, `@effect/platform-*@4.0.0-rc.110`, etc.
- **Package consolidation**: functionality from `@effect/platform`, `@effect/rpc`, `@effect/cluster` and others now lives in the core `effect` package. Packages that remain separate are platform/provider/tech-specific: `@effect/platform-*`, `@effect/sql-*`, `@effect/ai-*`, `@effect/opentelemetry`, `@effect/atom-*`, `@effect/vitest`.
  - Verified consequence: `@effect/platform-cloudflare-workers` no longer exists on npm (registry query returns Unauthorized = no such package); Cloudflare Workers integration is provided by `alchemy/Cloudflare` instead.
- **Unstable module system**: unstable modules ship under `effect/unstable/*` import paths and may receive breaking changes in minor releases; everything else follows strict semver. Modules graduate to top-level as they stabilize. Verified `effect@4.0.0-rc.110` package exports (from npm metadata):
  `unstable/ai, unstable/cli, unstable/rpc, unstable/sql, unstable/http, unstable/schema, unstable/socket, unstable/cluster, unstable/httpapi, unstable/process, unstable/workers, unstable/devtools, unstable/encoding, unstable/eventlog, unstable/workflow, unstable/reactivity, unstable/persistence, unstable/observability`.
- **Modules this effort touches**:
  - `effect/unstable/http` — `HttpServerRequest`, `HttpServerResponse` (+ `.text/.json/.stream/.empty/.setBody`), `HttpClient`, `FetchHttpClient`, `HttpPlatform`, `HttpEffect`, `HttpStatus`, `Headers`, `Etag`, … (verified index.d.ts). This is the fetch-handler surface Alchemy wires (alchemy/Cloudflare source imports exactly these paths).
  - `effect/unstable/rpc` — `Rpc`, `RpcGroup`, `RpcClient`, `RpcServer`, `RpcSchema`, `RpcSerialization` (schema-validated RPC for trust boundaries; alchemy/cloudflare/apis/effect-rpc). **Not** needed for the internal hub handoff — Alchemy's schemaless bridge covers that — see DO section.
  - `effect/unstable/socket` — `Socket.makeWebSocket`, `layerWebSocketConstructorGlobal` (Effect-native WS client used in Alchemy's own test examples; alchemy/cloudflare/compute/hibernatable-websockets).
  - `effect/unstable/persistence` — durable-execution primitives `KeyValueStore`, `PersistedCache`, `PersistedQueue`, `RateLimiter`, `Redis` (verified index.d.ts). Relevant only if we want Effect-native durable queues/caches; the relay's state already lives in DO storage, so likely out of scope.
  - `effect/unstable/workers` — **web-worker/threads** module (`Worker`, `WorkerRunner`, `Transferable`), *not* Cloudflare Workers. Do not confuse with the Cloudflare platform.
  - Top-level `effect/Crypto` exists as a stable module (verified file list) — the Effect crypto service (candidate for the noble BLAKE3/Ed25519 question in R3/R5, but note noble stays the parity-safe default per map "Out of scope").
- **Tree-shaking/bundle facts**: fiber runtime rewritten for lower memory overhead; a minimal Effect program bundles to ~6.3 KB min+gz, with Schema ~15 KB (MIGRATION.md "Performance and Bundle Size"). Alchemy is built to exploit this: `.make()`/Live implementations are tree-shaken out of consumers that only import the class (alchemy.run cross-worker-DO page).
- **Migration notes relevant when porting plain TS** (from MIGRATION.md and its sub-guides):
  - Services: `Context.Tag`/`Effect.Tag`/`Effect.Service` → **`Context.Service`**; class form is `class X extends Context.Service<X, Shape>()("X") {}` (identifier string moves to the end); `Effect.Service`'s auto-`.Default` layer and `dependencies` option are gone — build layers explicitly with `Layer.effect`; v4 convention names layers `layer`/`layerTest`. Static accessor proxies removed; `Service.use`/`useSync` exist but **`yield*` is preferred** (migration/services.md).
  - Error handling: `catchAll`→`catch`, `catchAllCause`→`catchCause`, `catchSome`→`catchFilter` (with `Filter`), `catchSomeCause`→`catchCauseFilter`, `catchSomeDefect` removed; new `catchReason`/`catchReasons`/`catchEager` (migration/error-handling.md). `catchTag` unchanged.
  - Schema (migration/schema.md): `Schema.decodeUnknown`→`decodeUnknownEffect`, `decode`→`decodeEffect`, `decodeUnknownEither`→`decodeUnknownExit`, `decodeEither`→`decodeExit`, `encodeUnknown`→`encodeUnknownEffect`, `encode`→`encodeEffect`, `encodeUnknownEither`→`encodeUnknownExit`, `encodeEither`→`encodeExit`; `parseJson`→`fromJsonString`/`UnknownFromJsonString`; `Union/Tuple/TemplateLiteral/Literals` take arrays (`Union([A,B])`, `Literals(["a","b"])`); filters renamed `is*` (`isGreaterThan`, `isMinLength`, …) used via `.check(...)`; `*FromSelf` schemas dropped the suffix (`Date`, `Duration`, `Chunk`, …); `validate*` removed → `decode*` + `toType`; transforms are `from.pipe(decodeTo(to, SchemaTransformation.transform({decode, encode})))`; `Data(schema)` removed (deep structural equality by default). Decode failures now throw/fail with `Schema.SchemaError` carrying a `SchemaIssue`.
  - Effect subtyping → Yieldable; `Effect.fn` for effectful functions with arbitrary parameters (used by Alchemy for WS handlers); `Effect.gen` generators as today (migration/index + alchemy docs usage).
- **Version policy while on the RC line**: rc.110 was released 2026-08-17 and rc releases land frequently (per GitHub releases feed). R2's typecheck/CI and the map's "upgrade policy" note should pin exact versions and treat rc bumps as expected churn.

## Worker entry in Alchemy

Primary sources: alchemy.run/cloudflare (index), alchemy.run/cloudflare/compute/workers, alchemy.run/infrastructure-as-effects/phases, alchemy.run/cloudflare/security/secrets-env; package source `alchemy/src/Cloudflare/Workers/*`.

**Shape** — a Worker is a Resource with an infrastructure definition and a runtime Effect in one program:

```typescript
export default Cloudflare.Worker(
  "Worker",
  { main: import.meta.url },
  Effect.gen(function* () {           // INIT phase (plan time + cold start)
    return {
      fetch: Effect.gen(function* () { // RUNTIME phase (per request)
        const request = yield* HttpServerRequest;
        return HttpServerResponse.text("Hello, world!");
      }),
    };
  }),
);
```

- Two-phase: outer `Effect.gen` = **init phase** (runs at plantime to discover bindings, and at runtime cold start to build clients); returned handlers = **runtime phase** (only inside a deployed handler). `ALCHEMY_PHASE` env/config key is `plan` (deploy/plan/dev) vs `runtime` (deployed Worker); `ALCHEMY_DEV=true` under `alchemy dev`. Bindings' deploy-time registration is fenced behind the `__ALCHEMY_RUNTIME__` global guard. (alchemy.run/infrastructure-as-effects/phases)
- **fetch handler**: `yield* HttpServerRequest` gives the request (path, method, headers; `.raw` native Request is attached by the bridge — `HttpServer.ts` source); return an `HttpServerResponse` (`.text/.json/.stream/.empty`). The bridge converts via `HttpServerResponse.toWeb` and handles HEAD/stream scope transfer (source `HttpServer.ts`). Init closure runs once per isolate; each event gets a fresh `Scope` closed via `ctx.waitUntil` after the response; `Effect.addFinalizer` in a handler runs after the response is sent. No isolate-teardown hook — acquire cleanup-needing things in handlers. (compute/workers "Isolate scope vs request scope")
- **Class form** for cross-worker typing and modular runtimes:
  `class W extends Cloudflare.Worker<W, Bindings, Deps>()("W", { main }, Effect.gen(...)) {}` — `Worker<Self, Bindings, Deps>`; the third slot `Deps` declares DO classes (or Workers) the script publishes. `W.make(...)` (default export) carries the runtime; rolldown tree-shakes `.make()` out of consumers that import only the class.
- **Bindings/env resolution**: everything is a typed client resolved in init — e.g. `yield* Cloudflare.R2.ReadWriteBucket(Bucket)` then `.pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketBinding))`. DO namespaces bind with `const counters = yield* Counter;` in init (registers binding + class-migration metadata). Secrets/env: any `effect/Config` yielded in **init** is read at deploy time and bound (`Config.redacted` → `secret_text`, `Config.string` → `plain_text`); unwrap with `Redacted.value` at call sites. `Worker.URL` injects the Worker's own URL as a binding. Async (non-Effect) Workers declare `env: {...}` and type with `Cloudflare.InferEnv`. (compute/workers; security/secrets-env)

**Mapping for this repo's `src/worker.ts`** (current v1: plain `fetch(request, env)` handler with `/ping`, `/relay` upgrade validation, subprotocol negotiation, DO handoff — verified in repo):
- `/ping`: trivial branch in `fetch` returning `HttpServerResponse.empty({ status: 200 })` with `Access-Control-Allow-Origin: *` + `Cache-Control: no-store` (mirror relay-protocol.md §1.1; current code).
- `/relay`: read `request.url`/`request.headers` from `HttpServerRequest`; keep the same validation (Upgrade == `websocket`, `Sec-WebSocket-Key` present, `Sec-WebSocket-Version` == `13`, subprotocol negotiation over `iroh-relay-v2|v1`, 400s otherwise — current code + relay-protocol.md §1.1).
- **Handoff into the DO**: the typed stub exposes `fetch` — `return yield* hubs.getByName("hub").fetch(request)` forwards the HttpServerRequest to the DO instance; the DO's `fetch` returns the upgrade response (alchemy docs: "the typed equivalent of 'forward this HTTP request to the DO'" — hibernatable-websockets page, and DurableObject API reference "Worker → DO HTTP forwarding"). The Worker response **is** the WebSocket handshake.
- **Subprotocol echo is the open question**: relay-protocol.md §1.1 requires the 101 to echo the chosen subprotocol ("workerd does not do this automatically" — comment in the repo's current `src/worker.ts`, which re-wraps the DO response to set `Sec-WebSocket-Protocol`). Alchemy's `Cloudflare.upgrade()` (source `Workers/WebSocket.ts`) currently builds the 101 with `new WebSocketPair()` + `ctx.acceptWebSocket(serverSocket)` and **accepts no headers/options — it cannot echo a subprotocol as-is**. Options to verify in R4: (a) set the header on the DO-returned `HttpServerResponse` in the Worker handler before returning; (b) extend/patch upgrade to take response headers. **Unverified — flagged for R4 (see Gaps).**
- Where env/bindings resolve: HUB binding no longer comes from `wrangler.toml` env — `yield* RelayHub` in init (see Deploy section).

## Durable Object in Alchemy

Primary sources: alchemy.run/cloudflare/compute/durable-objects, alchemy.run/cloudflare/compute/cross-worker-durable-object, alchemy.run/cloudflare/compute/hibernatable-websockets, API reference alchemy.run/providers/cloudflare/workers/durableobject, source `Workers/DurableObjectBridge.ts` + `Workers/DurableObjectState.ts` + `Workers/WebSocket.ts`.

**Two-phase pattern** — same shape as Workers, with the state resolved in the outer Effect and the public API returned from the inner one:

```typescript
export default class Counter extends Cloudflare.DurableObject<Counter>()(
  "Counter",
  Effect.gen(function* () {
    // outer (init): resolve instance state + shared dependencies
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      // inner (runtime): per-instance setup + public API
      let count = (yield* state.storage.get<number>("count")) ?? 0;
      return {
        increment: () => Effect.gen(function* () { count += 1; yield* state.storage.put("count", count); return count; }),
        get: () => Effect.succeed(count),
      };
    });
  }),
) {}
```

- `Cloudflare.DurableObjectState` = per-instance handle for `storage` (transactional KV, SQLite-backed), `acceptWebSocket`, `getWebSockets`, alarms, `waitUntil`. The `state` **reference** is resolved in the outer Effect; `state.storage.*` / `state.getWebSockets()` are **`RuntimeContext`-colored** — the type system only allows them in the inner (runtime) Effect (note in durable-objects page + API reference).
- **Every method returned from the inner Effect becomes a typed RPC method** — "no schemas, no serialization boilerplate" (schemaless RPC): any function returning `Effect` or `Stream`. `getByName(name)` (and `getById`) yields a fully typed stub; `locationHint` option places new instances by region. Typed failures cross the wire intact (`_tag` + own fields; class identity is stripped — catch via `Effect.catchTag`, not `instanceof`). Streams pull lazily under backpressure (apis/schemaless). This is the **internal hub handoff** mechanism — no `effect/unstable/rpc` needed inside the relay.
- **Modular form** (recommended when the DO class is imported by multiple files): `class Counter extends Cloudflare.DurableObject<Counter>()("Counter") {}` + `export default Counter.make(Effect.gen(...))`; rolldown tree-shakes `.make()` out of non-host bundles.
- **Worker ↔ DO wiring**: host Worker does `const counters = yield* Counter;` (init) — registers the binding + class migration metadata. Cross-script: host declares `, Counter` as third type arg; consumers bind `Counter.from(HostWorker)` (scriptName-based binding).
- **Call scope vs isolate scope** (durable-objects page "Call scope vs isolate scope" + bridge source): the entrypoint's init runs once per isolate (`blockConcurrencyWhile` in constructor); every DO activation — including **hibernatable-WebSocket wakes, which re-run the constructor/inner init** — reuses the built layer. Each method call / `fetch` / `alarm` / WS event runs with a **fresh `Scope`**, closed via `state.waitUntil` after the call settles (`DurableObjectBridge.ts` `#execute`); `Effect.addFinalizer` inside a method runs after the RPC response; a returned Stream keeps the scope alive until drained. No isolate-teardown hook: cleanup belongs in methods.

**Hibernation WebSocket lifecycle** (hibernatable-websockets page; `DurableObjectBridge.ts` `webSocketMessage`/`webSocketClose`):
- Accept: DO `fetch` handler calls `const [response, socket] = yield* Cloudflare.upgrade();` — builds the 101, `acceptWebSocket`s the server socket, returns `[effectResponse, serverSocket]` (source `WebSocket.ts`). `socket.send/close/serializeAttachment/deserializeAttachment`.
- Handlers returned from the inner Effect: `webSocketMessage: Effect.fn(function* (socket, message: string | ArrayBuffer) {...})`, `webSocketClose: Effect.fn(function* (ws, code, reason) {...})` (bridge also passes `wasClean`), plus `alarm`.
- **Hibernation rehydration**: when the DO is evicted and woken by a WS message, the inner init re-runs with an empty in-memory map; restore sessions via `for (const socket of yield* state.getWebSockets()) { ...socket.deserializeAttachment()... }` at the top of the inner init. This is exactly the v1 hub's socket-attachment semantics (v1 `SocketAttachment` persisted via `serializeAttachment` — repo `src/hub.ts`), so the pattern ports 1:1.
- **Alarms**: a single DO alarm timestamp; Alchemy layers a SQLite-backed scheduler on top — `yield* Cloudflare.Workers.scheduleEvent(id, runAt, payload)` upserts into a DO-local table and sets the alarm; the `alarm` handler drains with `const fired = yield* Cloudflare.Workers.processScheduledEvents;`. Maps well onto the v1 hub's single periodic alarm driving keepalive/pong-timeouts/establish-timeout (current constants in `src/hub.ts`: 5s alarm, 15s ping, 5s pong deadline, 30s establish timeout).
- **Storage**: `state.storage` KV is transactional and SQLite-backed; DurableObjectStorage source (~10 KB) wraps get/put/delete/… — the `sentTo` map and any persistent counters port directly. (No need for `effect/unstable/persistence` unless we want Effect-native persisted queues/caches — out of scope.)
- The schema-based alternative `Cloudflare.RpcDurableObject` exists (serves an Effect RPC group on the DO's `fetch`) but the docs mark it as **no longer the suggested path for DO method calls** — its niche is `Schema.Class` identity across the boundary or external clients speaking RPC over WS (cloudflare/apis/effect-rpc). Not needed here.

## Deploy & build model

Primary sources: alchemy.run/cloudflare (index), getting-started, cli/deploy, cli (TUI), infrastructure-as-effects/phases, environments/local-development, environments/ci, cross-worker-durable-object (migrations), npm metadata (deps).

- **Does Alchemy replace wrangler.toml?** Yes for this repo's needs. The app is defined as an `Alchemy.Stack` in `alchemy.run.ts` (composition root):

```typescript
export default Alchemy.Stack(
  "MyApp",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Worker;
    return { url: worker.url }; // stack outputs
  }),
);
```

- **CLI**: `bun alchemy deploy` (plan → approve → apply; skips prompt when no changes; `--yes` non-interactive; `--stage <name>`; `--dry-run` = `alchemy plan`; `--adopt` for pre-existing resources). Interactive TUI; in CI/plain terminals it prints a plan and requires `--yes`. Credentials: interactive login per provider saved to `~/.alchemy/profiles.json` (no env vars required; `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` also work).
- **Phases**: every command runs init at **plantime** to discover bindings and build the plan; init re-runs at runtime cold start. `ALCHEMY_PHASE=plan|runtime`, `ALCHEMY_DEV`.
- **Bundling**: rolldown (alchemy@2.0.0-beta.72 depends on `rolldown@1.1.5`); Workers upload as bundles (~14–15 KB in doc examples); `.make()`/Live exports are tree-shaken from consumers that import only classes.
- **DO class + migrations**: declaring a DO (yield class in Worker init) registers the binding **and class-migration metadata** — no `[[migrations]]` block in a toml. Moves between hosts use Cloudflare's `transferred_classes` via `transferredFrom: "FormerHost"` on the class declaration; undeclared moves fail before upload with `DurableObjectTransferRequired` ("data is never silently destroyed"). Not needed for this repo (single worker + single DO, `new_classes`-style first migration is emitted automatically), but relevant if the DO ever moves.
- **How this repo's wrangler.toml maps** (current: `name = "iroh-worker"`, `main = "src/worker.ts"`, `compatibility_date = "2025-09-01"`, `[durable_objects] bindings = [{ name = "HUB", class_name = "RelayHub" }]`, `[[migrations]] tag = "v1" new_classes = ["RelayHub"]`, `[observability] enabled = true`):
  - `Cloudflare.Worker("iroh-worker", { main: "src/worker.ts", ... })` — name + entry preserved as the Worker resource; compatibility flags are a Worker prop (docs mention compatibility flags as part of the resource definition).
  - `yield* RelayHub` in the Worker's init replaces the `HUB` binding declaration and the `new_classes` migration.
  - Observability: docs cover Axiom/Analytics Engine; Cloudflare-side settings like logpush are script-level props — exact equivalence for `[observability]` **not verified** (see Gaps).
  - `wrangler.toml` becomes unused (can be deleted; `.wrangler/` dir already gitignored). `wrangler dev` is replaced by `alchemy dev`.
- **`alchemy dev`** (local development): Workers run **locally in workerd** (same runtime as prod) with hot reload in ms; KV/R2/D1/Queues emulated locally with `dev:`-prefixed ids; non-emulatable resources deploy live into your personal stage (`dev_$USER` default); `Alchemy.remote()` opts a resource live; `alchemy tail`/`logs` for deployed logs. Default dev URL `http://localhost:1337` (custom via `dev: { port }`).
- **Stages & CI**: `--stage prod|pr-42|dev_$USER` isolates every resource per stage (own state + physical names). CI = `alchemy deploy --stage $STAGE --yes` in GitHub Actions; documented pattern: `pr-{number}` preview stages deployed on PR open, `alchemy destroy --stage pr-{n}` on close, prod on main; credentials provisioned as code (scoped Cloudflare API token minted by an admin-profile stack, pushed as Actions secrets) (environments/ci). This repo has no CI today (no `.github/`), so R6 adds this fresh.
- **Implication for the parity gate**: the deployed surface is `worker.url` (workers.dev subdomain, enabled by default; custom domains managed as resources). The v1 loopback/latency harnesses point at a URL — under Alchemy they point at `alchemy dev`'s URL (localhost:1337) or the deployed stage URL.

## Testing story

Primary sources: alchemy.run/testing, testing/testing-a-stack, test-harness, cloudflare/tutorial/part-3, cloudflare/compute/hibernatable-websockets (test section), cross-worker-durable-object (test section); @effect/vitest rc.110; repo test/ layout.

- **Two harnesses**: `alchemy/Test/Bun` (bun:test) and `alchemy/Test/Vitest` (vitest) — both expose `const { test, beforeAll, deploy } = Test.make({ providers: Cloudflare.providers(), state: Cloudflare.state() })`; `beforeAll(deploy(Stack))` deploys the real stack once per suite (or against the local dev runtime) and yields outputs (`url`) as an Effect; tests are written as Effects.
- **`@effect/vitest`** (unified version `4.0.0-rc.110`): effect-aware `test`/`expect` — `expect(yield* effect).toEqual(...)`. Used in Alchemy's own docs (`import { expect } from "@effect/vitest"`). This is the natural home for the migrated `test/codec.test.ts` (currently plain vitest) once the codec is Schema-based or service-based.
- **Codec unit tests**: v4 Schema decoders are effectful — `Schema.decodeUnknownEffect` / `Schema.encodeEffect` (naming per migration/schema.md), sync variants `decodeUnknownSync`/`decodeSync`. Golden bytes from W1 (test/codec.test.ts keeps them) port directly as decode/encode round-trip assertions.
- **Loopback/WS tests**: Alchemy's WS test pattern uses `Socket.makeWebSocket(url)` + `socket.writer` + `Queue` drain + `Deferred` open-handshake + `Effect.scoped`, providing `Socket.layerWebSocketConstructorGlobal` (works on Bun and Node 22+) — see hibernatable-websockets page test section. The repo's `test/loopback.mjs` / `test/latency.mjs` use the `ws` npm client against a running `wrangler dev`; under Alchemy they run against `alchemy dev`'s URL (workerd-local) or a deployed stage URL — keep them as the parity baseline (R7), optionally in addition to Effect-native socket tests.
- **Latency baseline**: `test/latency.mjs` (N=200 handshake + A→B datagram forward, p50/p99) — R7 compares the Alchemy worker's numbers against the pre-R6 baseline within noise.
- **Local dev testing**: `alchemy dev` runs the same workerd runtime locally, so DO/WS behavior (hibernation, alarms, subprotocol) can be exercised without deploying; but hibernation eviction timing is not guaranteed to reproduce locally — R5 must confirm how the effect runtime behaves across eviction (docs describe the re-run semantics; local workerd does implement hibernation).

## Gaps & risks

Explicitly unverified or risky items; later tickets must check these against primary sources again:

1. **Effect v4 still on the RC line** (rc.110 as of today; rc releases land frequently — e.g. rc.110 released 2026-08-17). APIs may change between rc releases; the MIGRATION.md itself says it evolves. The whole dependency set must move together (single version number). Pin exact versions (see table) and treat upgrades as a deliberate step.
2. **effect.website blog posts unreachable**: the 40-beta launch post and the Feb→May recap post (https://effect.website/blog/releases/effect/40-beta, /blog/effect-v4beta-launch-to-may-recap/) timed out from this environment (5+ attempts, webfetch and curl). All Effect-v4 claims above are sourced from the `Effect-TS/effect` MIGRATION.md and the packages' own metadata instead — not from the launch/recap narrative. Anyone citing the launch blog should re-fetch it.
3. **Subprotocol echo in the 101**: `Cloudflare.upgrade()` (alchemy source `Workers/WebSocket.ts`) accepts no headers — the required `Sec-WebSocket-Protocol` echo (relay-protocol.md §1.1; strict clients reject without it) is **not** covered by any fetched primary source. The v1 worker re-wraps the DO response to add the header; under Alchemy the Worker fetch handler receives the DO-returned `HttpServerResponse` and must either set the header on it or the DO must build its own 101. **R4 must spike this against workerd.** (Plausible paths exist, but nothing above is verified.)
4. **Alchemy surface in flux**: alchemy is itself pre-1.0 (`2.0.0-beta.72`); docs and source already show deprecated-vs-current patterns (e.g. `RpcDurableObject` explicitly marked "no longer the suggested path"). The `Cloudflare.upgrade()` signature, `DurableObjectState` surface, and `Worker<Self, Bindings, Deps>` slots may shift — pin alchemy exactly and re-read the docs at R4/R5 spike time.
5. **tsgo is Alpha**: `@effect/tsgo` 0.36.5 explicitly "currently in Alpha. Expect breaking changes between releases and some missing features compared to the previous TypeScript-based version"; it embeds a **pinned** TypeScript-Go with a patch set (README). Requires a native TypeScript ≥ 7 install alongside (`typescript@latest`/`@typescript/native`); `effect-tsgo` must replace `tsgo`, not run alongside. Supported-oxlint pins are 1.77.0/1.78.0 — check the oxlint patch guide (`docs/README.md` in the tsgo repo) during R2.
6. **wrangler compatibility/observability equivalence unverified**: how Alchemy's Worker resource models `compatibility_date`/`compatibility_flags` and Cloudflare-side observability/logpush settings was only glimpsed (docs mention compatibility flags on the resource; observability docs cover Axiom/Analytics Engine) — exact equivalence with the current `wrangler.toml` `[observability]` block is not asserted here. R4/R6 should verify against the Worker API reference (alchemy.run/providers/cloudflare/workers/worker).
7. **`@typescript/native-preview` vs `typescript` 7**: both exist; tsgo's setup/`patch` tries `typescript`, then `@typescript/native`, and accepts `--typescript-package`. Which one this repo should install (plain `typescript@7.0.2` vs the preview package) is an R2 decision — do not assume both work identically with the current tsconfig (`moduleResolution: Bundler`, workers-types).
8. **Hibernation-under-Alchemy not yet proven**: the docs describe the re-run semantics and the docs' chat example rehydrates via `getWebSockets()`; whether the effect runtime + bridge preserves v1's exact socket-attachment behavior (attachment payload must stay JSON-serializable — v1 `SocketAttachment` is; a future version with `Uint8Array` challenge fields must stay JSON-safe for `serializeAttachment`) is an R5 acceptance item.
9. **Vitest version**: repo currently uses vitest ^3.1.0; alchemy's catalog uses vitest ^4.1.8 and `@effect/vitest` rc.110 (unified with effect rc) — expect a vitest major bump in R2/R6; verify `@effect/vitest@rc`'s supported vitest range from its package metadata at that time.

## Decision-support summary (what R2–R7 depend on)

- **R2 (@effect/tsgo adoption)**: install `@effect/tsgo@0.36.5` + native `typescript@7.0.2` (or `@typescript/native-preview` alias) + `oxlint@1.78.0`; `npx @effect/tsgo setup` configures the tsconfig plugin; `effect-tsgo patch` swaps the editor LSP; oxlint Type-Aware rules via the oxlint-tsgolint patch (`oxlint-tsgolint@7.0.2001`); `tsgo` typecheck script; supported-component pins table in the tsgo README is the source of truth. Effect v4 ("smol") is the primary target of all 50+ diagnostics; v3 also supported. tsgo is Alpha — expect churn.
- **R3 (codec shape)**: Schema v4 rename map (decodeUnknownEffect/decodeEffect/encodeEffect, `Union([...])`, `check(is...)`, `decodeTo` + `SchemaTransformation` for transforms) is in migration/schema.md — full tables above under "Effect v4 quick tour". Service/layer pattern is `Context.Service<Self, Shape>()(id)` + explicit `Layer.effect` (no auto `.Default`). Error handling renames (`catchAll`→`catch`) in migration/error-handling.md. Crypto home: top-level `effect/Crypto` exists (stable) but noble BLAKE3 is the parity-safe default per map Out-of-scope; decision stays in R3/R5.
- **R4 (Worker entry)**: exact shape + imports in "Worker entry in Alchemy" above — `Cloudflare.Worker` two-phase, `HttpServerRequest`/`HttpServerResponse` from `effect/unstable/http`, bindings/secrets resolved in init, `yield* RelayHub` registers the DO + migration. **Must resolve the subprotocol-echo gap (Gap 3)** and verify `/ping` headers + 404s map cleanly. Deploy model: `alchemy.run.ts` Stack replaces wrangler.toml; `alchemy dev` (workerd, localhost:1337) replaces `wrangler dev`. Reference implementation on this exact stack: `crosshatch/crosshatch` (Effect v4 + Alchemy `Cloudflare.Worker` merchant, `HttpRouter` + `ChxHttp` layers).
- **R5 (RelayHub DO)**: two-phase `Cloudflare.DurableObject`, `Cloudflare.DurableObjectState` (storage/acceptWebSocket/getWebSockets/waitUntil), hibernation rehydration loop in inner init, `Effect.fn` WS handlers + `alarm` with `Cloudflare.Workers.scheduleEvent`/`processScheduledEvents`, fresh Scope per call/event closed via waitUntil, schemaless typed RPC (`getByName`) for the internal handoff (no schema ceremony — apis/schemaless), `locationHint` optional. Streaming (RPC Stream) is available if the hub ever needs it.
- **R6 (execute refactor)**: version pins table; whole-effect-ecosystem moves as one version; migrate service/layer/error-handling/Schema idioms per the migration guides; move `wrangler.toml` semantics into the Stack/Worker/DO declarations; `bun alchemy deploy --stage <s> --yes` for CI; keep `src/` untouched until v1 W4 closes (map constraint, not a research fact).
- **R7 (parity gate)**: baseline = current codec golden bytes (test/codec.test.ts), `test/loopback.mjs` and `test/latency.mjs` (N=200, p50/p99) against `alchemy dev`'s URL (or deployed stage), two-browser E2E recheck. Wire protocol frozen at iroh-relay 1.0.3 (research/relay-protocol.md) — the 101 must echo the subprotocol (Gap 3 is the one protocol behavior at risk).

## Sources

- https://alchemy.run/cloudflare/ · /getting-started · /cli · /cli/deploy · /infrastructure-as-effects/phases · /environments/local-development · /environments/ci · /apis/schemaless · /cloudflare/compute/workers · /cloudflare/compute/durable-objects · /cloudflare/compute/cross-worker-durable-object · /cloudflare/compute/hibernatable-websockets · /cloudflare/apis/effect-rpc · /cloudflare/security/secrets-env · /providers/cloudflare/workers/durableobject · /llms.txt (all fetched 2026-08-17)
- alchemy package metadata: https://registry.npmjs.org/alchemy/latest (2.0.0-beta.72, deps incl. rolldown 1.1.5, `@alchemy.run/cloudflare-runtime`, `@distilled.cloud/*`)
- alchemy source (github.com/alchemy-run/alchemy, main): `packages/alchemy/src/Cloudflare/Workers/{DurableObject,DurableObjectBridge,DurableObjectState,HttpServer,WebSocket,index}.ts`
- Effect v4: https://github.com/Effect-TS/effect/blob/main/MIGRATION.md + migration/{services,error-handling,schema}.md; npm dist-tags (effect `rc` = 4.0.0-rc.110); GitHub releases feed (rc.110 released 2026-08-17); effect@4.0.0-rc.110 package exports (unstable module list)
- tsgo: https://github.com/Effect-TS/tsgo (README) · https://effect-ts-tsgo.mintlify.app/ · https://www.npmjs.com/package/@effect/tsgo (0.36.5)
- npm dist-tags for effect, alchemy, @effect/tsgo, @effect/vitest, typescript, @typescript/native-preview, oxlint (2026-08-17)
- Repo state: wrangler.toml, package.json, tsconfig.json, src/{worker,hub,protocol}.ts, test/{codec.test.ts,loopback.mjs,latency.mjs}
- Reference implementation (not crypto primitives — x402 payments toolkit, but a live Effect v4 + Alchemy `Cloudflare.Worker`): https://github.com/crosshatch/crosshatch (README "Example Merchant")
- Unreachable (recorded in Gaps): effect.website blog posts (40-beta launch, Feb→May recap)
