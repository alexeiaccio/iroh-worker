# R3 — Protocol codec shape: spike & decision

> Prototype ticket R3 · alchemy-refactor map. Decided 2026-08-17.
> Spec this codec implements: `../research/../research/relay-protocol.md` (v1,
> wire frozen at iroh-relay 1.0.3).

## The two candidate shapes

**(a) Effect Schema codec** — model each frame as a `Schema`, decode via
`Schema.decodeUnknownEffect` / encode via `Schema.encodeEffect`, varints as
schemas.

**(b) Pure functional module** — hand-rolled byte codec (as v1 `src/protocol.ts`),
optionally surfaced through a tagged `Effect.service` only where a DI seam earns
its keep (crypto, config).

## Spike findings (against the actual wire, `test/codec.test.ts` golden bytes)

The relay codec is **positional binary**, not structured data:

- Frame tag is a **QUIC varint**; handshake string lengths are **postcard
  LEB128** — two different varints, both far from Schema's built-in binary
  helpers.
- Datagram frames: 32-byte key + 1 ECN byte + (batch) 2-byte `NonZeroU16`
  segment-size + opaque contents, capped by `MAX_PACKET_SIZE` on the **hot
  path** (every forwarded datagram is decoded *and* re-encoded).
- Every decode failure must map to a specific WS close code (1002 protocol
  error / 1008 policy) with an exact reason string — the current code
  distinguishes them precisely.

Schema's strengths (declarative transforms, JSON/msgpack codecs, `Schema.Class`
identity, OpenAPI/RPC interop) buy nothing here: the contract is a **frozen
spec**, not an external schema; there is no JSON-ish shape; and the hot path
should not pay schema-machinery overhead per frame. Encoding the two varints
+ positional layout as schemas is *more* code than the hand-rolled version and
reintroduces decode-close-code mapping by hand.

## Decision

**Keep the wire codec a pure functional module** (option b): byte-exact,
hand-rolled, no Schema on the frame layer. Preserve v1's
`src/protocol.ts` functions 1:1 so golden bytes stay identical (parity bar).

- **Crypto stays** `@noble/hashes` BLAKE3 (derive-key with `context`, required
  by the frozen handshake — `effect/Crypto` has no blake3 derive-key) +
  WebCrypto Ed25519. Matches the map's Out-of-scope.
- **Effect is used where it earns it**: the Worker entry and DO hub (R4/R5) as
  effects/services, and the handshake verify path exposed for test injection.
  The codec module itself stays dependency-light so it can be unit-tested in
  isolation (and reused by the loopback harness).

## Consequence for R5/R6

`protocol.ts` is ported unchanged (pure); R5 wraps state/config/crypto at the
DO boundary. Schema is **not** pulled into the relay's wire path.