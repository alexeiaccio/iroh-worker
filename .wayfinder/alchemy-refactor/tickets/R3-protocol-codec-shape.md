---
id: R3
title: Protocol codec shape (Schema vs pure module)
type: prototype
status: closed
blocked_by: []
assigned: dev
---

## Question

What shape does the frame codec (`src/protocol.ts`) take under Effect v4?

Options to spike:
- **Effect Schema** — `Schema` buffer/embedded codecs, varints as schemas: wire
  types become schemas, decode/encode run on the datagram hot path.
- **Pure functional module** wrapped in a tagged `Effect.service` — crypto
  (WebCrypto Ed25519 + `@noble/hashes/blake3` derive-key) and the codec stay as
  today, exposed through the service.

Compare bundle impact (v4 tree-shaking is the pitch), type ergonomics for the
hub, and parity risk against the frozen 1.0.3 wire format. Pick one.

## Acceptance

- Both spikes built as throwaways; decision recorded with bundle/parity notes.
- The chosen shape reproduces `test/codec.test.ts` vectors byte-for-byte.

## Resolution

Closed 2026-08-17. Spike: `prototypes/R3-codec-shape.md`.

**Decision: keep the wire codec a pure functional module** (no Effect Schema on
the frame layer). The relay codec is positional binary (QUIC + postcard
varints, fixed 32-byte keys, ECN byte, batch segment-sizes) with per-error WS
close codes on the per-datagram hot path; Schema buy nothing against a frozen
spec and would cost bundle + per-frame decode/encode overhead plus manual
close-code remapping. `src/protocol.ts` is ported byte-identical (parity bar).
Crypto stays noble BLAKE3 (derive-key) + WebCrypto Ed25519; `effect/Crypto` has
no blake3 derive-key. Effect is used at the Worker/DO boundaries (R4/R5), not
on the wire.