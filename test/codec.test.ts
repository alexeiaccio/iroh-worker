import { describe, expect, it } from "vitest";
import {
  DOMAIN_SEP_CHALLENGE,
  FrameType,
  MAX_PACKET_SIZE,
  StatusCode,
  blake3DeriveKey,
  decodeClientAuth,
  decodeDatagramFrame,
  decodePostcardVarint,
  decodeQuicVarint,
  encodeDatagramFrame,
  encodeEndpointGone,
  encodeFrame,
  encodePing,
  encodePong,
  encodePostcardVarint,
  encodeQuicVarint,
  encodeServerChallenge,
  encodeServerConfirmsAuth,
  encodeServerDeniesAuth,
  encodeStatus,
  fromHex,
  hex,
  importVerifyKey,
  messageToSign,
  parseFrame,
  verifySignature,
} from "../src/protocol";
import { generateKeyPairSync, sign } from "node:crypto";

// Golden bytes from the W1 spec (upstream iroh-relay test snapshots).
// Key = SecretKey::from_bytes([42u8; 32]) → public key bytes:
const KEY42 = fromHex(
  "197f6b23e16c8532c6abc838facd5ea789be0c76b2920334039bfa8b3d368d61",
);
const HELLO = new TextEncoder().encode("Hello World!");

describe("varint", () => {
  it("QUIC varint encodes/decodes", () => {
    for (const n of [0, 1, 6, 63, 64, 16383, 16384, 2 ** 30 - 1, 2 ** 30, 2 ** 48]) {
      const enc = encodeQuicVarint(n);
      const dec = decodeQuicVarint(enc);
      expect(dec.value).toBe(n);
      expect(dec.bytes).toBe(enc.length);
    }
  });

  it("QUIC varint length classes", () => {
    expect(encodeQuicVarint(0).length).toBe(1);
    expect(encodeQuicVarint(63).length).toBe(1);
    expect(encodeQuicVarint(64).length).toBe(2);
    expect(encodeQuicVarint(2 ** 14 - 1).length).toBe(2);
    expect(encodeQuicVarint(2 ** 14).length).toBe(4);
    expect(encodeQuicVarint(2 ** 30).length).toBe(8);
    // all relay frame tags are 1 byte
    for (let t = 0; t <= 13; t++) expect(encodeQuicVarint(t).length).toBe(1);
  });

  it("postcard (LEB128) varint", () => {
    for (const n of [0, 1, 127, 128, 16383, 16384, 0xffff_ffff]) {
      const enc = encodePostcardVarint(n);
      expect(decodePostcardVarint(enc).value).toBe(n);
    }
    expect(encodePostcardVarint(300).join(",")).toBe("172,2");
  });
});

describe("frame golden vectors (upstream snapshots)", () => {
  it("Ping([42;8])", () => {
    expect(hex(encodePing(new Uint8Array(8).fill(42)))).toBe("09" + "2a".repeat(8));
  });
  it("Pong([42;8])", () => {
    expect(hex(encodePong(new Uint8Array(8).fill(42)))).toBe("0a" + "2a".repeat(8));
  });
  it("EndpointGone(key42)", () => {
    expect(hex(encodeEndpointGone(KEY42))).toBe("08" + hex(KEY42));
  });
  it("Status(SameEndpointIdConnected)", () => {
    expect(hex(encodeStatus(StatusCode.SameEndpointIdConnected))).toBe("0d01");
  });
  it("Status(Healthy)", () => {
    expect(hex(encodeStatus(StatusCode.Healthy))).toBe("0d00");
  });
  it("Datagram(4) single, ecn=Ce", () => {
    const frame = encodeDatagramFrame(
      FrameType.ClientToRelayDatagram,
      KEY42,
      3,
      null,
      HELLO,
    );
    expect(hex(frame)).toBe("04" + hex(KEY42) + "03" + hex(HELLO));
  });
  it("Batch(5) with segment size", () => {
    const frame = encodeDatagramFrame(
      FrameType.ClientToRelayDatagramBatch,
      KEY42,
      3,
      6,
      HELLO,
    );
    expect(hex(frame)).toBe("04".replace("04", "05") + hex(KEY42) + "03" + "0006" + hex(HELLO));
  });
  it("RelayToClientDatagram(6) / Batch(7) use the same payload layout", () => {
    const single = encodeDatagramFrame(FrameType.RelayToClientDatagram, KEY42, 3, null, HELLO);
    const batch = encodeDatagramFrame(
      FrameType.RelayToClientDatagramBatch,
      KEY42,
      3,
      6,
      HELLO,
    );
    expect(single[0]).toBe(6);
    expect(batch[0]).toBe(7);
    expect(parseFrame(single).tag).toBe(FrameType.RelayToClientDatagram);
    expect(parseFrame(batch).tag).toBe(FrameType.RelayToClientDatagramBatch);
  });
});

describe("frame parse", () => {
  it("round-trips tags", () => {
    for (const tag of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13]) {
      const frame = encodeFrame(tag, new Uint8Array([1, 2, 3]));
      expect(parseFrame(frame).tag).toBe(tag);
    }
  });
  it("rejects unknown tags", () => {
    expect(() => parseFrame(Uint8Array.of(14))).toThrow("unknown frame type");
    // 0xC8 → 8-byte varint (prefix 3) truncated to one byte
    expect(() => parseFrame(Uint8Array.of(200))).toThrow("unexpected end");
    // full 8-byte varint encoding a huge tag → unknown
    const huge = encodeQuicVarint(2 ** 40);
    expect(() => parseFrame(huge)).toThrow("unknown frame type");
  });
  it("rejects truncated varint", () => {
    expect(() => parseFrame(new Uint8Array(0))).toThrow();
  });
});

describe("datagram decode", () => {
  it("decodes single + batch", () => {
    const single = encodeDatagramFrame(FrameType.ClientToRelayDatagram, KEY42, 2, null, HELLO);
    const d1 = decodeDatagramFrame(parseFrame(single).payload, false);
    expect(hex(d1.key)).toBe(hex(KEY42));
    expect(d1.ecn).toBe(2);
    expect(d1.segmentSize).toBeNull();
    expect(hex(d1.contents)).toBe(hex(HELLO));

    const batch = encodeDatagramFrame(
      FrameType.ClientToRelayDatagramBatch,
      KEY42,
      3,
      6,
      HELLO,
    );
    const d2 = decodeDatagramFrame(parseFrame(batch).payload, true);
    expect(d2.segmentSize).toBe(6);
  });
  it("batch with segment_size 0 decodes as single (NonZeroU16 semantics)", () => {
    const frame = encodeDatagramFrame(
      FrameType.ClientToRelayDatagramBatch,
      KEY42,
      0,
      0,
      HELLO,
    );
    const d = decodeDatagramFrame(parseFrame(frame).payload, true);
    expect(d.segmentSize).toBeNull();
  });
  it("undersized frames rejected", () => {
    expect(() => decodeDatagramFrame(new Uint8Array(1), false)).toThrow();
    expect(() => decodeDatagramFrame(new Uint8Array(2), true)).toThrow();
  });
  it("oversized frames rejected (MAX_PACKET_SIZE)", () => {
    const big = new Uint8Array(MAX_PACKET_SIZE + 1);
    expect(() => decodeDatagramFrame(big, false)).toThrow();
  });
});

describe("handshake codec", () => {
  it("ServerChallenge = tag 0 + 16 bytes", () => {
    const ch = new Uint8Array(16).fill(9);
    const frame = encodeServerChallenge(ch);
    expect(frame.length).toBe(17);
    expect(frame[0]).toBe(0);
  });
  it("ClientAuth = tag 1 + postcard [32B key][varint(64)+sig]", () => {
    const payload = new Uint8Array(32 + 1 + 64);
    payload.fill(1, 0, 32);
    payload[32] = 64;
    payload.fill(2, 33);
    const frame = encodeFrame(FrameType.ClientAuth, payload);
    const auth = decodeClientAuth(parseFrame(frame).payload);
    expect(auth.publicKey.length).toBe(32);
    expect(auth.signature.length).toBe(64);
    expect(auth.publicKey[0]).toBe(1);
    expect(auth.signature[0]).toBe(2);
  });
  it("ClientAuth rejects non-postcard layouts", () => {
    // raw 96 bytes without the signature length prefix is not what clients send
    const raw = new Uint8Array(96).fill(1);
    expect(() => decodeClientAuth(raw)).toThrow();
  });
  it("ServerConfirmsAuth = single 0x02 byte", () => {
    expect(hex(encodeServerConfirmsAuth())).toBe("02");
  });
  it("ServerDeniesAuth = tag 3 + LEB128 len + utf8", () => {
    const frame = encodeServerDeniesAuth("signature invalid");
    expect(frame[0]).toBe(3);
    // "signature invalid" is 17 bytes → 0x11
    expect(frame[1]).toBe(17);
    expect(new TextDecoder().decode(frame.slice(2))).toBe("signature invalid");
  });
  it("ServerDeniesAuth long reason uses multi-byte LEB128", () => {
    const reason = "x".repeat(300);
    const frame = encodeServerDeniesAuth(reason);
    expect(decodePostcardVarint(frame.slice(1)).value).toBe(300);
  });
});

describe("blake3 derive_key (cross-checked against rust blake3 crate)", () => {
  it("matches rust blake3::derive_key golden output", () => {
    const challenge = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const out = blake3DeriveKey("iroh-relay handshake v1 challenge signature", challenge);
    expect(hex(out)).toBe("b185f5d0c79df21046863e5b10ca1651776eded5845e810c4d65492bc8309c98");
  });
  it("messageToSign uses the challenge domain separation", () => {
    const ch = new Uint8Array(16).fill(3);
    const m = messageToSign(ch);
    expect(m.length).toBe(32);
    // different challenge → different message
    expect(hex(m)).not.toBe(hex(messageToSign(new Uint8Array(16).fill(4))));
  });
});

describe("ed25519 verify path (worker-side crypto)", () => {
  it("verifies a node-crypto signature over messageToSign", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pkRaw = Uint8Array.from(
      Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url"),
    );
    const challenge = new Uint8Array(16).fill(5);
    const message = messageToSign(challenge);
    const sig = sign(null, message, privateKey);
    const key = await importVerifyKey(pkRaw);
    expect(await verifySignature(key, message, new Uint8Array(sig))).toBe(true);
    expect(await verifySignature(key, message, new Uint8Array(64).fill(0))).toBe(false);
  });
});

describe("hex helpers", () => {
  it("round-trips", () => {
    const bytes = Uint8Array.from([0, 1, 0xab, 0xff]);
    expect(hex(bytes)).toBe("0001abff");
    expect(fromHex("0001abff")).toEqual(bytes);
  });
});
