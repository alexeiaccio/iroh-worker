// Shared helpers for loopback tests: ed25519 keypairs (node crypto),
// challenge signing (blake3 derive_key via noble, same as the worker),
// and a tiny client-side relay codec.
import { generateKeyPairSync, sign } from "node:crypto";
import { blake3 } from "@noble/hashes/blake3";

export const DOMAIN_SEP_CHALLENGE = "iroh-relay handshake v1 challenge signature";

export function newKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Uint8Array.from(Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url"));
  return {
    publicKey: raw,
    hex: Buffer.from(raw).toString("hex"),
    sign(message) {
      return new Uint8Array(sign(null, message, privateKey));
    },
  };
}

export function deriveKey(challenge) {
  return blake3(challenge, { context: DOMAIN_SEP_CHALLENGE });
}

export function signChallenge(keypair, challenge) {
  return keypair.sign(deriveKey(challenge));
}

// --- minimal frame codec (client side of the tests) ---
export const T = {
  ServerChallenge: 0,
  ClientAuth: 1,
  ServerConfirmsAuth: 2,
  ServerDeniesAuth: 3,
  ClientToRelayDatagram: 4,
  ClientToRelayDatagramBatch: 5,
  RelayToClientDatagram: 6,
  RelayToClientDatagramBatch: 7,
  EndpointGone: 8,
  Ping: 9,
  Pong: 10,
  Status: 13,
};

export function frame(tag, payload = new Uint8Array(0)) {
  const out = new Uint8Array(1 + payload.length);
  out[0] = tag;
  out.set(payload, 1);
  return out;
}

export function clientAuth(keypair, challenge) {
  const sig = signChallenge(keypair, challenge);
  const sigLen = postcardVarint(64);
  const payload = new Uint8Array(32 + sigLen.length + 64);
  payload.set(keypair.publicKey, 0);
  payload.set(sigLen, 32);
  payload.set(sig, 32 + sigLen.length);
  return frame(T.ClientAuth, payload);
}

export function postcardVarint(n) {
  const out = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return Uint8Array.from(out);
}

export function datagram(dstHex, contents, { batch = false, segmentSize = null } = {}) {
  const dst = Buffer.from(dstHex, "hex");
  const headLen = 32 + 1 + (batch ? 2 : 0);
  const payload = new Uint8Array(headLen + contents.length);
  payload.set(dst, 0);
  payload[32] = 0; // ecn
  if (batch) {
    payload[33] = (segmentSize ?? contents.length) >> 8;
    payload[34] = (segmentSize ?? contents.length) & 0xff;
  }
  payload.set(contents, headLen);
  return frame(batch ? T.ClientToRelayDatagramBatch : T.ClientToRelayDatagram, payload);
}

export function ping(payload = new Uint8Array(8).fill(7)) {
  return frame(T.Ping, payload);
}

export function pong(payload) {
  return frame(T.Pong, payload);
}

export function parse(data) {
  const tag = data[0];
  return { tag, payload: data.slice(1) };
}

export function datagramOf(payload, isBatch) {
  const key = Buffer.from(payload.slice(0, 32)).toString("hex");
  const ecn = payload[32];
  let segmentSize = null;
  let off = 33;
  if (isBatch) {
    segmentSize = (payload[33] << 8) | payload[34];
    off = 35;
  }
  return { key, ecn, segmentSize, contents: payload.slice(off) };
}

export function postcardStr(payload) {
  let len = 0;
  let shift = 0;
  let i = 0;
  for (; i < 5 && i < payload.length; i++) {
    const b = payload[i];
    len += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return new TextDecoder().decode(payload.slice(i + 1, i + 1 + len));
}

export function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

export function logPass(name) {
  console.log(`[+] PASS — ${name}`);
}
