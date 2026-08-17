// iroh relay protocol v2 codec (server side).
// Spec: .wayfinder/research/relay-protocol.md, verified against iroh-relay 1.0.3.

import { blake3 } from "@noble/hashes/blake3";

export const PUBLIC_KEY_LENGTH = 32;
export const SIGNATURE_LENGTH = 64;
export const CHALLENGE_LENGTH = 16;
export const PING_PAYLOAD_LENGTH = 8;

// MAX_PACKET_SIZE: 64 KiB, enforced on the relay-frame payload (after tag).
export const MAX_PACKET_SIZE = 64 * 1024;
// WS-level message cap on the real server (1 MiB). workerd has its own
// message limit; we additionally reject anything above this at the codec.
export const MAX_FRAME_SIZE = 1024 * 1024;

export enum FrameType {
  ServerChallenge = 0,
  ClientAuth = 1,
  ServerConfirmsAuth = 2,
  ServerDeniesAuth = 3,
  ClientToRelayDatagram = 4,
  ClientToRelayDatagramBatch = 5,
  RelayToClientDatagram = 6,
  RelayToClientDatagramBatch = 7,
  EndpointGone = 8,
  Ping = 9,
  Pong = 10,
  Health = 11,
  Restarting = 12,
  Status = 13,
}

export const FRAME_TYPE_NAMES: Record<number, string> = {
  0: "ServerChallenge",
  1: "ClientAuth",
  2: "ServerConfirmsAuth",
  3: "ServerDeniesAuth",
  4: "ClientToRelayDatagram",
  5: "ClientToRelayDatagramBatch",
  6: "RelayToClientDatagram",
  7: "RelayToClientDatagramBatch",
  8: "EndpointGone",
  9: "Ping",
  10: "Pong",
  11: "Health",
  12: "Restarting",
  13: "Status",
};

// ---------------------------------------------------------------------------
// QUIC varint (RFC 9000 §16): 2-bit length prefix, big-endian remainder.
// All relay tags fit in one byte, but handshake strings use postcard's
// LEB128 varint, so we need both.
// ---------------------------------------------------------------------------

export function encodeQuicVarint(value: number): Uint8Array {
  if (value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error(`varint out of range: ${value}`);
  }
  if (value < 2 ** 6) return Uint8Array.of(value);
  if (value < 2 ** 14) {
    const v = (1 << 14) | value;
    return Uint8Array.of((v >> 8) & 0xff, v & 0xff);
  }
  if (value < 2 ** 30) {
    const v = (2 << 30) | value;
    return Uint8Array.of(
      (v >>> 24) & 0xff,
      (v >>> 16) & 0xff,
      (v >>> 8) & 0xff,
      v & 0xff,
    );
  }
  const hi = Math.floor(value / 2 ** 32) | 0;
  const lo = value >>> 0;
  return Uint8Array.of(
    (3 << 6) | ((hi >>> 24) & 0x3f),
    (hi >>> 16) & 0xff,
    (hi >>> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >>> 16) & 0xff,
    (lo >>> 8) & 0xff,
    lo & 0xff,
  );
}

export function decodeQuicVarint(buf: Uint8Array, off = 0): { value: number; bytes: number } {
  if (off >= buf.length) throw new Error("varint: unexpected end");
  const first = buf[off];
  const prefix = first >> 6;
  const len = 1 << prefix;
  if (off + len > buf.length) throw new Error("varint: unexpected end");
  let value = first & 0x3f;
  for (let i = 1; i < len; i++) value = value * 256 + buf[off + i];
  return { value, bytes: len };
}

// postcard (LEB128, little-endian base-128) — used for handshake string
// lengths and nothing else in this protocol.
export function encodePostcardVarint(value: number): Uint8Array {
  if (value < 0 || value > 0xffff_ffff) throw new Error(`postcard varint out of range: ${value}`);
  const out: number[] = [];
  let v = value;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return Uint8Array.from(out);
}

export function decodePostcardVarint(
  buf: Uint8Array,
  off = 0,
): { value: number; bytes: number } {
  let value = 0;
  let shift = 0;
  let i = off;
  while (i < buf.length && i - off < 5) {
    const b = buf[i++];
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return { value, bytes: i - off };
    shift += 7;
  }
  throw new Error("postcard varint: unexpected end");
}

// ---------------------------------------------------------------------------
// Frame envelope
// ---------------------------------------------------------------------------

export interface Frame {
  tag: FrameType;
  payload: Uint8Array;
}

export function encodeFrame(tag: FrameType, payload: Uint8Array): Uint8Array {
  const tagBytes = encodeQuicVarint(tag);
  const out = new Uint8Array(tagBytes.length + payload.length);
  out.set(tagBytes, 0);
  out.set(payload, tagBytes.length);
  return out;
}

export function parseFrame(data: Uint8Array): Frame {
  const { value: tag, bytes } = decodeQuicVarint(data);
  if (tag < 0 || tag > 13 || !(tag in FRAME_TYPE_NAMES)) {
    throw new Error(`unknown frame type: ${tag}`);
  }
  if (data.length - bytes > MAX_FRAME_SIZE) {
    throw new Error(`frame too large: ${data.length - bytes}`);
  }
  return { tag: tag as FrameType, payload: data.slice(bytes) };
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0) throw new Error("odd hex length");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ---------------------------------------------------------------------------
// Handshake frames (postcard payloads)
// ---------------------------------------------------------------------------

export function encodeServerChallenge(challenge: Uint8Array): Uint8Array {
  if (challenge.length !== CHALLENGE_LENGTH) throw new Error("challenge must be 16 bytes");
  return encodeFrame(FrameType.ServerChallenge, challenge);
}

export interface ClientAuth {
  publicKey: Uint8Array; // 32
  signature: Uint8Array; // 64
}

export function decodeClientAuth(payload: Uint8Array): ClientAuth {
  // postcard: [32B raw key][varint(64) + 64B sig].
  // PublicKey is a fixed [u8; 32] array (no length prefix); the signature
  // field is #[serde(with = "serde_bytes")] so it IS varint-length-prefixed.
  if (payload.length < PUBLIC_KEY_LENGTH) {
    throw new Error("ClientAuth payload too short");
  }
  const sigLen = decodePostcardVarint(payload, PUBLIC_KEY_LENGTH);
  if (sigLen.value !== SIGNATURE_LENGTH) {
    throw new Error(`ClientAuth signature length unexpected: ${sigLen.value}`);
  }
  const sigPtr = PUBLIC_KEY_LENGTH + sigLen.bytes;
  if (payload.length !== sigPtr + SIGNATURE_LENGTH) {
    throw new Error(
      `ClientAuth payload must be [32B key][varint(64)+sig], got ${payload.length} bytes`,
    );
  }
  return {
    publicKey: payload.slice(0, PUBLIC_KEY_LENGTH),
    signature: payload.slice(sigPtr),
  };
}

export function encodeServerConfirmsAuth(): Uint8Array {
  return encodeFrame(FrameType.ServerConfirmsAuth, new Uint8Array(0));
}

export function encodeServerDeniesAuth(reason: string): Uint8Array {
  const reasonBytes = new TextEncoder().encode(reason);
  const len = encodePostcardVarint(reasonBytes.length);
  const payload = new Uint8Array(len.length + reasonBytes.length);
  payload.set(len, 0);
  payload.set(reasonBytes, len.length);
  return encodeFrame(FrameType.ServerDeniesAuth, payload);
}

// ---------------------------------------------------------------------------
// Relay data frames (raw binary payloads)
// ---------------------------------------------------------------------------

export interface DatagramFrame {
  key: Uint8Array; // 32: dst (client→relay) or src (relay→client)
  ecn: number; // 0 = Not-ECT, 1 = ECT(1), 2 = ECT(0), 3 = CE
  segmentSize: number | null; // Some for batch frames
  contents: Uint8Array;
}

export function encodeDatagramFrame(
  tag: FrameType.ClientToRelayDatagram | FrameType.ClientToRelayDatagramBatch | FrameType.RelayToClientDatagram | FrameType.RelayToClientDatagramBatch,
  key: Uint8Array,
  ecn: number,
  segmentSize: number | null,
  contents: Uint8Array,
): Uint8Array {
  if (key.length !== PUBLIC_KEY_LENGTH) throw new Error("key must be 32 bytes");
  const isBatch =
    tag === FrameType.ClientToRelayDatagramBatch || tag === FrameType.RelayToClientDatagramBatch;
  const headLen = PUBLIC_KEY_LENGTH + 1 + (isBatch ? 2 : 0);
  if (contents.length + headLen > MAX_PACKET_SIZE) {
    throw new Error("datagram exceeds MAX_PACKET_SIZE");
  }
  const payload = new Uint8Array(headLen + contents.length);
  payload.set(key, 0);
  payload[PUBLIC_KEY_LENGTH] = ecn;
  if (isBatch) {
    payload[PUBLIC_KEY_LENGTH + 1] = (segmentSize ?? 0) >> 8;
    payload[PUBLIC_KEY_LENGTH + 2] = (segmentSize ?? 0) & 0xff;
  }
  payload.set(contents, headLen);
  return encodeFrame(tag, payload);
}

export function decodeDatagramFrame(payload: Uint8Array, isBatch: boolean): DatagramFrame {
  const minLen = PUBLIC_KEY_LENGTH + (isBatch ? 3 : 1);
  if (payload.length < minLen) throw new Error("datagram frame too short");
  if (payload.length > MAX_PACKET_SIZE) throw new Error("datagram exceeds MAX_PACKET_SIZE");
  const key = payload.slice(0, PUBLIC_KEY_LENGTH);
  const ecn = payload[PUBLIC_KEY_LENGTH];
  let segmentSize: number | null = null;
  let off = PUBLIC_KEY_LENGTH + 1;
  if (isBatch) {
    segmentSize = (payload[off] << 8) | payload[off + 1];
    if (segmentSize === 0) segmentSize = null; // NonZeroU16 semantics upstream
    off += 2;
  }
  return { key, ecn, segmentSize, contents: payload.slice(off) };
}

export function encodeEndpointGone(key: Uint8Array): Uint8Array {
  if (key.length !== PUBLIC_KEY_LENGTH) throw new Error("key must be 32 bytes");
  return encodeFrame(FrameType.EndpointGone, key);
}

export function encodePingPayload(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(PING_PAYLOAD_LENGTH));
}

export function encodePing(data: Uint8Array): Uint8Array {
  if (data.length !== PING_PAYLOAD_LENGTH) throw new Error("ping payload must be 8 bytes");
  return encodeFrame(FrameType.Ping, data);
}

export function encodePong(data: Uint8Array): Uint8Array {
  if (data.length !== PING_PAYLOAD_LENGTH) throw new Error("pong payload must be 8 bytes");
  return encodeFrame(FrameType.Pong, data);
}

export enum StatusCode {
  Healthy = 0,
  SameEndpointIdConnected = 1,
}

export function encodeStatus(status: StatusCode): Uint8Array {
  return encodeFrame(FrameType.Status, Uint8Array.of(status));
}

// ---------------------------------------------------------------------------
// Handshake signature (BLAKE3 key derivation + ed25519)
// ---------------------------------------------------------------------------

export const DOMAIN_SEP_CHALLENGE = "iroh-relay handshake v1 challenge signature";

export function blake3DeriveKey(context: string, keyMaterial: Uint8Array): Uint8Array {
  return blake3(keyMaterial, { context });
}

export function messageToSign(challenge: Uint8Array): Uint8Array {
  return blake3DeriveKey(DOMAIN_SEP_CHALLENGE, challenge);
}

// ed25519 verify via Web Crypto; key must be imported once per public key.
export function importVerifyKey(publicKey: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    publicKey as unknown as BufferSource,
    { name: "Ed25519" },
    false,
    ["verify"],
  );
}

export async function verifySignature(
  key: CryptoKey,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  return crypto.subtle.verify(
    "Ed25519",
    key,
    signature as unknown as BufferSource,
    message as unknown as BufferSource,
  );
}

// ---------------------------------------------------------------------------
// Subprotocol negotiation — shared by the Worker entry and the RelayHub DO.
// ---------------------------------------------------------------------------

export const RELAY_PROTOCOL_VERSIONS = ["iroh-relay-v2", "iroh-relay-v1"] as const;
export type RelayProtocolVersion = (typeof RELAY_PROTOCOL_VERSIONS)[number];

// prefer newest (v2 > v1), matching upstream `max()` in iroh-relay http.rs
export function negotiateProtocol(subprotocols: string): RelayProtocolVersion | null {
  const offered = subprotocols
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is RelayProtocolVersion =>
      (RELAY_PROTOCOL_VERSIONS as readonly string[]).includes(s),
    );
  if (offered.includes("iroh-relay-v2")) return "iroh-relay-v2";
  if (offered.includes("iroh-relay-v1")) return "iroh-relay-v1";
  return null;
}
