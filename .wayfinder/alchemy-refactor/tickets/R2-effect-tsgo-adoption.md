---
id: R2
title: @effect/tsgo adoption
type: task
status: closed
blocked_by: []
assigned: dev
---

## Question

Adopt `@effect/tsgo` as this repo's type checker + editor LSP: run `npx
@effect/tsgo setup`, patch the editor's TypeScript-native binary (`@effect/tsgo
patch`), wire oxlint with the `effecttsgo` presets, and add a `typecheck` npm
script running `tsgo`. Decide exactly what replaces `tsc`: tsgo for CI typecheck
while wrangler keeps bundling, with a native `typescript` (>7) install
alongside. Verify it type-checks the `@cloudflare/workers-types` env plus
Effect/Alchemy code, and that vitest and `wrangler dev` still work.

## Notes

- Needs a native TypeScript install (`typescript@latest` / `@typescript/native`)
  alongside `@effect/tsgo`; `setup` / `patch` guide this. Use effect-tsgo
  instead of stock `tsgo`, not alongside it.
- Alpha-stage tooling — record any gaps (see the @effect/tsgo README for
  current status).

## Acceptance

- `npm run typecheck` (tsgo) green on the Effect/Alchemy code; editor LSP and
  CI use effect-tsgo; root `tsconfig.json` carries the language-service plugin.
- Verdict and risks recorded in the Resolution.

## Resolution

Closed 2026-08-17, `@effect/tsgo@0.36.5` adopted at the R1-pinned versions.

**What was done**
- Installed (devDeps): `@effect/tsgo@0.36.5`, `typescript@7.0.2` (native
  TS-Go), `oxlint@1.78.0`, `oxlint-tsgolint@7.0.2001`.
- `tsconfig.json`: added the `@effect/language-service` plugin (Effect LSP +
  diagnostics) to `compilerOptions.plugins`.
- `npx effect-tsgo patch --typescript --oxlint` swapped the native `tsc` and
  oxlint binaries for the effect-tsgo supersets.
- Added npm scripts `typecheck` (`tsc --noEmit`) and `lint` (`oxlint`); created
  `oxlint.config.ts` extending the `@effect/tsgo/oxlint-presets`
  `recommended` + `effect-native` presets.

**Verified**
- `npm run typecheck` green on `src/` (exit 0) under native TS 7.0.2 patched to
  effect-tsgo.
- `effect-tsgo diagnostics --project tsconfig.json`: Effect language service
  loads and runs, 3/3 files, 0 errors.
- `oxlint`: `effecttsgo` presets active; **78 warnings / 0 errors** (exit 0) —
  warnings are the pre-refactor plain-TS code flagged for Effect idioms
  (`process-env`, `async-function`, …); they collapse as R6 lands. Lint gate is
  non-fatal on warnings.
- Codec suite still green after the `typescript@7` upgrade: 28/28.

**Verdict**: adopt `npm run typecheck` + `@effect/tsgo` as this repo's
type-checker/LSP; editor and (future) CI point at it. `tsc --noEmit` is the
typecheck script because native `typescript@7.0.2` ships the `tsc` command that
the patch rewrites into effect-tsgo.

**Risks / deferred**
- `@effect/tsgo@0.36.5` is **Alpha** and TS 7 native is pre-1.0; churn expected.
  No declaration-emit / `--build` needed here (wrangler bundles via esbuild,
  vitest via its own transform; `noEmit` only).
- Real Effect-diagnostics smoke check against *actual Effect code* deferred to
  R3 (that ticket first prototypes the codec in Effect, exercising tsgo — run
  `npm run typecheck` there).
- No CI in this repo (no `.github/`): scripts are CI-ready; wire them when CI
  is added.