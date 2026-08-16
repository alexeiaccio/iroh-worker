# Reference: `sternelee/iroh-relay-worker` (2026-08-16)

A working Cloudflare Workers + Durable Objects implementation of an
iroh-relay-compatible server endpoint. Found during W1; the closest existing
answer to W2.

Repo: https://github.com/sternelee/iroh-relay-worker

## What it does

- WSS upgrade at `/relay`, `Sec-WebSocket-Protocol: iroh-relay-v2`; rejects
  `token` (auth) that isn't a valid ed25519 `PublicKey` (401/400).
- Routes each connection to a **per-endpoint Durable Object**
  (`RelayEndpoint`, keyed `id_from_name(&hex)`), resumed from Hibernation on
  reconnect.
- Handshake: `ServerChallenge` (16 random bytes) → `ClientAuth` signature
  verified with BLAKE3-derived message (matches upstream
  `protos/handshake.rs::message_to_sign`) → `ServerConfirmsAuth` /
  `ServerDeniesAuth`; signed key must equal the route-token key (auth/route
  binding).
- Datagrams: frame 4 → validate dest pubkey → fan out via internal HTTP POST
  to the destination DO; frame 5 (batch) → split per segment. `Ping`/`Pong`
  keepalive (alarm every 15s; 30s pong timeout → GC). On close → broadcast
  `EndpointGone` to `peers` (cap 256, bounded-parallel 8×5s).
- Frame subset served over WS: 1,2,3,4,5,6,8,9,10 — **no streams** (QUIC-only
  in upstream) — confirms W1's "WS only needs the datagram subset".

## Evidence

- Native `iroh-relay` client handshake + A→B datagram: passing (`client-probe`).
- JS positive handshake with `Authorization` and with `?token=` (browser
  style): passing; auth-mismatch rejected.
- Application traffic: two `browser-chat` CLI nodes exchange gossip through
  this relay with `IROH_RELAY_URL=http://127.0.0.1:8787`.

## Gaps vs. the iroh-worker destination

1. **Auth token required.** Public iroh relays are open; the PoC needs the
   client to identify itself pre-upgrade because routing to the per-endpoint
   DO happens *before* the handshake reveals the key. Implication for W2: a
   no-auth public relay must use a **single hub DO** (register connections by
   the key from `ClientAuth`, so the id is only known post-handshake) — the
   per-endpoint DO model depends on a pre-auth routing key.
2. **Concealed-HTTP-auth / RFC 5705 unsupported** (TLS terminates at CF edge)
   — fine for browsers, which always use the explicit challenge anyway.
3. **v1 protocol not supported** — fine, iroh ≥0.98 speaks v2.
4. **QAD/QUIC not supported** (Workers can't UDP) — out of scope for us.
5. **W4 unanswered:** the passing e2e is native/CLI traffic. Whether a
   browser-wasm docs engine dial (the S7 question) works through a custom
   relay is still open.

## Direction for W2

- Decide the hub-vs-per-endpoint DO model against the no-auth requirement
  (PoC proves per-endpoint DO works; a hub DO is simpler for open relays).
- Stack either workers-rs (as here) or TS — both fine; the protocol codec is
  small either way.
- Steal the test harness shape: a Node WS smoke client + a real `iroh-relay`
  client probe for ground truth.
