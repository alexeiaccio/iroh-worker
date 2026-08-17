# iroh-worker

An **iroh relay for Cloudflare Workers**: a TypeScript implementation of the
relay *server* side of the iroh relay protocol (v2) on Workers + Durable
Objects, deployable as a general relay any iroh-in-browser app can point at
via `RelayMode::Custom`.

Motivated by the Spectre Pocket sync work (2026-08-16): n0's `dns.iroh.link`
pkarr server CORS-blocks browser publishes, and browser↔browser docs sync
over the n0 public relay is unreliable (iroh-docs 0.101 wasm). A first-party,
self-hostable relay on Workers is a general fix for any iroh-in-browser app.

> Planning tracker: `.wayfinder/` (map + tickets). All of W1–W4 are resolved;
> see `.wayfinder/map.md` and the Dev notes below.

## Status

- **W1/2** — wire-format spec + Worker implemented and verified:
  codec goldens, raw-WS loopback (14 tests), vitest integration, real
  `iroh-relay 1.0.3` client e2e, and a Chromium browser check all pass.
- **W3** — `RelayMode::Custom` validated: real iroh docs endpoints made the
  Worker their home relay; the share ticket embeds the Worker URL; a doc
  entry synced A→B through the relay (6/6 runs).
- **W4** — the wasm-vs-n0 S7 comparison is blocked in this environment (n0:
  DNS-egress restriction; wasm: crates.io `iroh 1.0.3` won't compile to
  wasm32 because `iroh-relay` links `hyper` unconditionally). Everything this
  repo controls is verified; the unblock + harness are documented in
  `.wayfinder/research/w4-attempt-log.md` and `consumer-wasm/`.

## Quick start

```sh
npm install
npx wrangler dev --port 8787 --ip 127.0.0.1   # the relay: ws://127.0.0.1:8787/relay
```

## Tests

```sh
npm run test:codec   # vitest: codec goldens + blake3 derive_key (rust-checked)
npm run test:loopback# raw-WS integration suite against a running wrangler dev
npx vitest run test/integration.test.mjs  # light vitest wrapper (needs dev up)
node test/latency.mjs                      # p50/p99 forward latency
```

Real clients, all pointed at `ws://127.0.0.1:8787`:

- `RELAY_URL=http://127.0.0.1:8787 cargo run --manifest-path client-probe/Cargo.toml --bin probe`
  — real iroh-relay 1.0.3 client (handshake, datagrams, EndpointGone, ping).
- `RELAY_URL=http://127.0.0.1:8787 cargo run --manifest-path consumer/Cargo.toml`
  — real iroh docs engine, `RelayMode::Custom`, ticket-embed + end-to-end
  sync (W3).
- Browser check: `node test/serve.mjs`, then open `http://127.0.0.1:8080/`
  in a browser (two native WebSockets, WebCrypto ed25519).

## Layout

```
src/protocol.ts   # v2 codec (QUIC varints, all frames, postcard handshake)
src/worker.ts     # /ping probe + /relay upgrade validation + negotiation
src/hub.ts        # RelayHub DO (hibernation): handshake, forwarding, keepalive
test/             # codec (vitest), loopback, integration, latency, browser page
client-probe/     # real iroh-relay 1.0.3 client e2e
consumer/         # real iroh docs engine via RelayMode::Custom (W3)
consumer-wasm/    # W4 wasm harness scaffold (blocked on crates.io wasm build)
wrangler.toml     # Worker + HUB Durable Object binding
```

Deploy: `npx wrangler login && npm run deploy` (then point apps at
`wss://<worker>/relay`).
