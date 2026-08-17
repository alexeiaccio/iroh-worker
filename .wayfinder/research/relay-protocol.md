# iroh relay protocol — wire format spec (W1)

> Source of truth: `iroh-relay 1.0.3` (= `n0-computer/iroh` tag `v1.0.3`,
> commit `f2eb930dda3779c6d852b72f3712aacd6e573ab1`), crates:
> `iroh-relay/src/protos/{common,handshake,relay,streams}.rs`,
> `iroh-relay/src/http.rs`, `iroh-relay/src/server/{client,clients,http_server}.rs`,
> `iroh-relay/src/ping_tracker.rs`, `iroh-relay/src/defaults.rs`.
> Cross-checked against the verified PoC implementation
> (`sternelee/iroh-relay-worker` `src/{protocol,do_relay,route}.rs`).
> Status: W1 closed.

This spec is what the TypeScript server (W2) is written against. Frame tag
values are stable across the iroh 1.x family; anything not listed here is not
part of `iroh-relay-v2`.

---

## 1. Transport

- **All relay traffic is WebSocket** — including native clients. In 1.0.3 the
  QUIC endpoint (port 7842, ALPN `/iroh-qad/0`) is used *only* for QUIC
  Address Discovery; it carries no relay frames. There are no relay-protocol
  transport differences to model: WS is the whole relay surface.
  (Pre-1.0 iroh used QUIC streams for relay traffic; that is gone.)
- Connection endpoint: `wss://<host>/relay` (path constant `RELAY_PATH`,
  HTTP GET). URL scheme rewrites: clients dial `ws://` for `http://` config
  URLs, `wss://` otherwise.
- **One binary WebSocket message = exactly one relay frame** (tag + payload).
  No length prefix, no concatenation. WS-level control frames (ping/pong/
  close) are handled by the WS stack, not the relay protocol; WS-level pings
  are auto-answered by both browser and native WS implementations. Non-binary
  WS messages are ignored (skipped).
- The server must echo the negotiated subprotocol in the 101 response —
  strict clients (Node `ws`, native iroh) reject the upgrade otherwise.

### 1.1 Upgrade negotiation

Client sends `Sec-WebSocket-Protocol: iroh-relay-v2, iroh-relay-v1`
(comma-separated, in preference order). Server:

1. Requires `Upgrade: websocket`, `Sec-WebSocket-Key`, `Sec-WebSocket-Version: 13`.
   Failures → HTTP 400 (version failure also replies `Sec-WebSocket-Version: 13`).
2. Splits the subprotocol header on `,`, trims, keeps any of
   `iroh-relay-v1`/`iroh-relay-v2`, picks the **max** (v2 > v1). None matched →
   HTTP 400.
3. Replies `101 Switching Protocols` with `Upgrade: websocket`,
   `Sec-WebSocket-Accept: base64(sha1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))`,
   `Sec-WebSocket-Protocol: <chosen>`, `Connection: upgrade`.

Also served by the real relay: `GET /ping` (net_report latency probe, empty
200 with `Access-Control-Allow-Origin: *`), `/generate_204` (captive-portal
probe), `/healthz`, `/robots.txt`. A Worker relay should implement at least
`/ping` (iroh `net_report` measures it) and 404 for everything else.

Auth token (optional; only when the relay operator requires it): native
clients send `Authorization: Bearer <token>`; browser clients (cannot set WS
headers) send `?token=<token>` query param. The public relay does not require
one; our hub relay (W2) will not either. `auth_token` is exposed to the
server's access control, nothing more.

### 1.2 Concealed (TLS keying-material) auth — not implementable on Workers

`x-iroh-relay-client-auth-v1` header carries `base64url-nopad(postcard {
public_key: 32B, signature: 64B, key_material_suffix: 16B })`, where the
signature is over the first 16 bytes of `export_keying_material(32×0x00,
"iroh-relay handshake v1", context = public_key)`. Requires TLS exporter
(RFC 5705) — **unavailable on Workers** (edge terminates TLS) and in browsers.
Servers that can't verify it simply ignore the header and fall back to the
explicit challenge (below). Browser clients never send it (they have no
exported keying material). **We always take the challenge path.**

---

## 2. Varint encoding (frame tags)

Frame type tags are QUIC variable-length integers (RFC 9000 §16): 2-bit
length prefix in the MSBs of the first byte, remaining bits big-endian.

| First byte prefix | Total bytes | Value bits |
|---|---|---|
| `00` | 1 | 6 |
| `01` | 2 | 14 |
| `10` | 4 | 30 |
| `11` | 8 | 62 |

All relay tags are 0–13 → always encoded in **one byte**.

## 3. Frame types

`FrameType` (iroh-relay 1.0.3, `protos/common.rs`), direction C→S =
client→server, S→C = server→client:

| Tag | Name | Direction | Payload (after tag) |
|---|---|---|---|
| 0 | `ServerChallenge` | S→C | postcard: 16B random challenge |
| 1 | `ClientAuth` | C→S | postcard: 32B pubkey + 64B signature |
| 2 | `ServerConfirmsAuth` | S→C | postcard: empty (0 bytes) |
| 3 | `ServerDeniesAuth` | S→C | postcard: varint len + UTF-8 reason |
| 4 | `ClientToRelayDatagram` | C→S | 32B dst + 1B ECN + payload |
| 5 | `ClientToRelayDatagramBatch` | C→S | 32B dst + 1B ECN + 2B seg size + payload |
| 6 | `RelayToClientDatagram` | S→C | 32B src + 1B ECN + payload |
| 7 | `RelayToClientDatagramBatch` | S→C | 32B src + 1B ECN + 2B seg size + payload |
| 8 | `EndpointGone` | S→C | 32B endpoint id |
| 9 | `Ping` | both | 8B payload |
| 10 | `Pong` | both | 8B payload (echo of Ping) |
| 11 | `Health` | S→C | UTF-8 problem string (v1 only, removed in v2) |
| 12 | `Restarting` | S→C | 4B u32 BE reconnect_in ms + 4B u32 BE try_for ms |
| 13 | `Status` | S→C | 1B discriminant (v2 only) |

Handshake frames (0–3) are **postcard-encoded**; relay frames (4–13) are
**raw binary** (no postcard).

### 3.1 Handshake frame payloads

PublicKey = 32 raw bytes. `[u8; N]` = N raw bytes. `String` = postcard varint
length (LEB128) + UTF-8 bytes.

- `ServerChallenge`: `challenge: [u8; 16]` — fresh CSPRNG bytes.
- `ClientAuth`: `public_key: [u8; 32]` (fixed array → **raw, no length prefix**),
  `signature: [u8; 64]` with `#[serde(with = "serde_bytes")]` → **postcard
  LEB128 length byte (0x40) + 64 raw bytes**. Total payload: 32 + 1 + 64 =
  97 bytes. (The serde_bytes prefix is the classic trap — verified against the
  live 1.0.3 client's bytes.)
- `ServerConfirmsAuth`: empty → 0 bytes.
- `ServerDeniesAuth`: `reason: String` (postcard varint length + UTF-8).

**Signature message** (`ServerChallenge::message_to_sign`):
```
message = blake3::derive_key("iroh-relay handshake v1 challenge signature", challenge)
```
BLAKE3 key-derivation mode with that exact domain-separation string, key =
the 16-byte challenge. The 32-byte output is what the client signs with
ed25519 (its own secret key) and the server verifies against the public key
inside `ClientAuth`. (Key derivation, not direct signing, so a malicious
relay can't harvest arbitrary 16-byte signatures.)

### 3.2 Datagram frames

`Datagrams` encoding (common to 4, 5, 6, 7):

- **Single** (4/6): `ecn: u8` then contents. ≥1 byte required after tag
  (the ECN byte itself); contents may be empty (clients refuse to send empty).
- **Batch** (5/7): `ecn: u8`, `segment_size: u16` big-endian, then contents
  = N × segment_size bytes. ≥3 bytes required. `segment_size == 0` decodes as
  a *single* datagram (NonZeroU16). The server forwards batches **unchanged**
  — segment_size preserved, same frame type (7 for 5); it does **not** split
  or reassemble. Splitting into per-segment datagrams is client-side work
  (`Datagrams::take_segments` in magicsock).
- ECN byte: 0 = Not-ECT, 1 = ECT(1), 2 = ECT(0), 3 = CE (RFC 3168 codepoints
  as `EcnCodepoint::from_bits`).

### 3.3 Other payloads

- `EndpointGone`: exactly 32 bytes.
- `Ping`/`Pong`: exactly 8 bytes.
- `Restarting`: `reconnect_in: u32 BE` + `try_for: u32 BE` milliseconds.
- `Status`: discriminant u8 — 0 = `Healthy`, 1 = `SameEndpointIdConnected`,
  other = `Unknown(n)` (clients must not fail on unknown discriminants).
- `Health` (v1): raw UTF-8 problem string; rejected in v2
  (`FrameNotAllowedInVersion`). `Status` similarly rejected in v1.

---

## 4. Handshake state machine (explicit challenge, v2)

Frames are strict: each side accepts only the expected tags next
(handshake); after it completes, *any* relay frame may arrive at any time.

**Server side** (per connection):
1. (Concealed header if present and verifiable — we never do this.)
2. Send `ServerChallenge` (16 random bytes).
3. Expect `ClientAuth`. Unexpected tag / bad decode / wrong tag → fail.
4. Verify `ed25519_verify(pubkey, blake3_derive_key(domain, challenge),
   signature)`. Fail → send `ServerDeniesAuth { reason: "signature invalid" }`,
   then **close the connection** (PoC closes with WS code 1008 policy
   violation; upstream just tears down the task).
5. Success → record endpoint id; now authorize (public relay: always allow) →
   send `ServerConfirmsAuth`. Connection is registered and enters the
   relaying state.

**Client side** (native and browser are identical here):
1. First inbound frame must be one of `{ServerChallenge, ServerConfirmsAuth,
   ServerDeniesAuth}` (the last two only on the concealed-auth fast path).
2. On challenge: send `ClientAuth`; expect `{ServerConfirmsAuth,
   ServerDeniesAuth}`.
3. `ServerDeniesAuth` → handshake error with reason; connection failed.

Timebox: real server aborts connections that don't complete the WS upgrade +
handshake within 30 s (`ESTABLISH_TIMEOUT`).

## 5. Relaying state semantics (server)

### 5.1 Registration / duplicate endpoint ids

- Registry: `endpoint_id → { active: Client, inactive: Vec<Client> }`.
- New connection for an already-connected id: old connection is deactivated
  (kept open), sent `Status(1) SameEndpointIdConnected` (v1: `Health`), new
  one becomes active. **Datagrams only ever go to the active connection.**
- When the active connection drops, the most recent inactive connection is
  promoted to active and sent `Status(0) Healthy` (v1: `Health`).

### 5.2 Datagram forwarding

- Receive `ClientToRelayDatagram(4)`/`Batch(5)` → look up dst endpoint id.
- dst not connected → **silently drop** (debug log + metric).
- dst's send queue full (512) → **drop** (log); queue closed → drop and
  `start_shutdown` the dst connection.
- Deliver as `RelayToClientDatagram(6)`/`Batch(7)` with src = sender's
  endpoint id, batch preserved unchanged. **Self-addressed datagrams are
  forwarded like any other** (upstream does not special-case them).
- Every successful delivery records `sent_to[src] += dst`.

### 5.3 Disconnect / `EndpointGone`

- On disconnect (clean close or error), broadcast `EndpointGone(<id>)` **only
  to the endpoint ids in `sent_to[<id>]`** (peers the departed node actually
  sent to). Delivered via a separate non-blocking message queue — if a peer's
  queue is full, the notification is dropped.
- If an inactive duplicate is still connected, it is promoted (5.1) and no
  `EndpointGone` is broadcast.

### 5.4 Keepalive

- Server sends `Ping` (8 random bytes) every `PING_INTERVAL = 15 s` **plus
  1–5 s jitter**, and resets the interval timer on **any** inbound frame from
  that client.
- Client must answer `Pong` echoing the 8 bytes. Server timeout = 5 s
  (3 × last measured RTT, clamped 500 ms…5 s); timeout → server closes the
  connection (→ 5.3 broadcast).
- Client → server `Ping`: server echoes `Pong` immediately with the same
  8 bytes.
- (Client side: the iroh endpoint's magicsock answers server pings and may
  send its own pings; browser clients do the same through the iroh wasm
  endpoint. The relay itself only needs the server-side behavior above.)

### 5.5 Other server→client messages

- `Status(1)` on duplicate-id deactivation; `Status(0)` on promotion (5.1).
- `Restarting(reconnect_in, try_for)` — advisory on relay shutdown.

## 6. Limits the server enforces (mirror in W2)

| Limit | Value | Where | Notes |
|---|---|---|---|
| `MAX_PACKET_SIZE` | 64 KiB (65536) | relay frame payload (after tag) on decode; whole frame on client send | enforced per relay frame |
| `MAX_FRAME_SIZE` | 1 MiB | WS message cap (both server & client `max_payload_len`) | a single WS message ≥ 1 MiB is rejected at the WS layer |
| `PER_CLIENT_SEND_QUEUE_DEPTH` | 512 messages | per-destination outbound queue | overflow → drop packet |
| `SERVER_WRITE_TIMEOUT` | 2 s | per write to a client | wedged client → connection dropped |
| `PING_INTERVAL` | 15 s + 1–5 s jitter | server keepalive | reset on any inbound frame |
| Pong timeout | 5 s (3×RTT, 500 ms–5 s) | server | timeout → close + `EndpointGone` |
| `ESTABLISH_TIMEOUT` | 30 s | WS upgrade + handshake | abort if not established |
| Rate limit | optional `client_rx` bytes/s | server config | off by default; `accept_conn_limit` unimplemented |

Not server-side limits but relevant: `EndpointGone` broadcast is bounded by
the `sent_to` relation (not global fan-out); per-client queues are bounded so
a slow peer cannot pin the relay.

## 7. Golden frame vectors (upstream test snapshots)

Key used: `SecretKey::from_bytes([42u8; 32])`, public key bytes:
`19 7f 6b 23 e1 6c 85 32 c6 ab c8 38 fa cd 5e a7 89 be 0c 76 b2 92 03 34 03 9b fa 8b 3d 36 8d 61`

```
Ping([42;8])                    09 2a 2a 2a 2a 2a 2a 2a 2a
Pong([42;8])                    0a 2a 2a 2a 2a 2a 2a 2a 2a
EndpointGone(key)               08 <32B key>
Status(SameEndpointIdConnected) 0d 01
Restarting(10ms, 20ms)          0c 00 00 00 0a 00 00 00 14
Datagram(4) dst=key, ecn=Ce, "Hello World!"
                                04 <32B key> 03 48 65 6c 6c 6f 20 57 6f 72 6c 64 21
Batch(5)  dst=key, ecn=Ce, seg=6, "Hello World!"
                                05 <32B key> 03 00 06 48 65 6c 6c 6f 20 57 6f 72 6c 64 21
RelayToClientDatagram(6)        06 <32B key> 03 48 65 6c 6c 6f 20 57 6f 72 6c 64 21
RelayToClientDatagramBatch(7)   07 <32B key> 03 00 06 48 65 6c 6c 6f 20 57 6f 72 6c 64 21
Health("Hello? Yes this is dog.") 0b 48 65 6c 6c 6f 3f 20 ...
```

Handshake bytes (derived, checked with the live client): `ServerChallenge` =
`00` + 16 bytes; `ClientAuth` = `01` + 32B key + `0x40` + 64B signature
(postcard: signature is serde_bytes → LEB128-prefixed; key is a fixed array →
raw); `ServerConfirmsAuth` = `02` (1 byte total); `ServerDeniesAuth` = `03` +
LEB128(len) + UTF-8 reason.

## 8. What the Worker relay must handle (WS subset)

- **Receive from client**: `ClientAuth(1)`, `ClientToRelayDatagram(4)`,
  `ClientToRelayDatagramBatch(5)`, `Ping(9)`, `Pong(10)`, WS close.
- **Send to client**: `ServerChallenge(0)`, `ServerConfirmsAuth(2)`,
  `ServerDeniesAuth(3)`, `RelayToClientDatagram(6)`, `RelayToClientDatagramBatch(7)`,
  `EndpointGone(8)`, `Ping(9)`, `Pong(10)`, `Status(13)`.
- Never sent in practice: `Health(11)` (v1), `Restarting(12)` (optional
  nicety), `KeyMaterialClientAuth` header (impossible on Workers).
- Batches pass through unchanged; only tag 5→7 and the src/dst key swap.
