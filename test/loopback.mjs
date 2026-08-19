// Loopback integration tests against a running wrangler dev instance.
// Usage: WS_URL=ws://127.0.0.1:8787 node test/loopback.mjs
import WebSocket from "ws";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import {
  T,
  assert,
  clientAuth,
  datagram,
  datagramOf,
  frame,
  logPass,
  newKeypair,
  parse,
  ping,
  pong,
  postcardStr,
} from "./helpers.mjs";

const WS_URL = process.env.WS_URL ?? "ws://127.0.0.1:8787";
const RELAY = `${WS_URL}/relay`;

function connect(keypair, { subprotocol = "iroh-relay-v2,iroh-relay-v1", token = null } = {}) {
  const url = new URL(RELAY);
  if (token) url.searchParams.set("token", token);
  const protocols = subprotocol.split(",").map((s) => s.trim());
  const ws = new WebSocket(url.toString(), protocols);
  const queue = [];
  const waiters = [];
  ws.on("message", (data, isBinary) => {
    const bytes = isBinary ? new Uint8Array(data) : new Uint8Array(0);
    const frame = parse(bytes);
    const w = waiters.shift();
    if (w) w(frame);
    else queue.push(frame);
  });
  const next = () =>
    new Promise((resolve) => {
      if (queue.length) resolve(queue.shift());
      else waiters.push(resolve);
    });
  // Like next(), but resolves `null` if no frame arrives within `ms` — keeps
  // tests from hanging forever when the server stops sending frames (e.g. the
  // W6 alarm regression: a silent no-ping server used to hang the suite).
  // The pending waiter is removed on timeout so it can't swallow a later frame
  // (a naive `Promise.race([next(), sleep(ms)])` leaks the waiter — a frame
  // arriving after a timeout then resolves the abandoned promise instead of
  // the current one, silently eating the frame).
  const nextTimeout = (ms) =>
    new Promise((resolve) => {
      if (queue.length) {
        resolve(queue.shift());
        return;
      }
      const waiter = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
      waiters.push(waiter);
      const timer = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        resolve(null);
      }, ms);
    });
  const opened = new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  const closed = new Promise((resolve) => {
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  return { ws, next, nextTimeout, opened, closed };
}

async function handshake(keypair, opts) {
  const c = connect(keypair, opts);
  await c.opened;
  const challenge = await c.next();
  assert(challenge.tag === T.ServerChallenge, "first frame is ServerChallenge");
  assert(challenge.payload.length === 16, "challenge is 16 bytes");
  c.ws.send(clientAuth(keypair, challenge.payload));
  const resp = await c.next();
  return { c, challenge: challenge.payload, resp };
}

// ---------------------------------------------------------------- tests

async function testHandshakePositive() {
  const kp = newKeypair();
  const { c, resp } = await handshake(kp);
  assert(resp.tag === T.ServerConfirmsAuth, "gets ServerConfirmsAuth");
  logPass("explicit-challenge handshake (valid ed25519 signature)");
  c.ws.close(); // don't leak the socket — it would skew later keepalive/GC tests
  return { kp };
}

async function testHandshakeNegative() {
  const kp = newKeypair();
  const c = connect(kp);
  await c.opened;
  const challenge = await c.next();
  // Corrupt the signature: same keypair signs the right message, one byte flipped.
  const auth = clientAuth(kp, challenge.payload);
  auth[auth.length - 1] ^= 0xff;
  c.ws.send(auth);
  const deny = await c.next();
  assert(deny.tag === T.ServerDeniesAuth, "gets ServerDeniesAuth");
  assert(postcardStr(deny.payload) === "signature invalid", "denial reason matches upstream");
  const { code } = await c.closed;
  assert(code === 1008, `closed with 1008, got ${code}`);
  logPass("invalid signature denied + closed 1008");
}

async function testDatagramForward() {
  const a = newKeypair();
  const b = newKeypair();
  const { c: ca } = await handshake(a);
  const { c: cb } = await handshake(b);

  const payload = new TextEncoder().encode("hello from A");
  ca.ws.send(datagram(b.hex, payload));
  const recv = await cb.next();
  assert(recv.tag === T.RelayToClientDatagram, "B receives RelayToClientDatagram");
  const d = datagramOf(recv.payload, false);
  assert(d.key === a.hex, "src key is A");
  assert(Buffer.from(d.contents).equals(Buffer.from(payload)), "payload matches");
  logPass("A → B single datagram round-trip");

  // batch: forwarded unchanged (segment size preserved)
  const batchPayload = new TextEncoder().encode("0123456789abcdefghijklmnop");
  ca.ws.send(datagram(b.hex, batchPayload, { batch: true, segmentSize: 6 }));
  const recvBatch = await cb.next();
  assert(recvBatch.tag === T.RelayToClientDatagramBatch, "B receives RelayToClientDatagramBatch");
  const db = datagramOf(recvBatch.payload, true);
  assert(db.key === a.hex, "batch src is A");
  assert(db.segmentSize === 6, "batch segment size preserved (upstream behavior)");
  assert(Buffer.from(db.contents).equals(Buffer.from(batchPayload)), "batch payload matches");
  logPass("A → B batch forwarded unchanged (tag 5→7, segment size intact)");

  // unknown dst: silent drop, A stays alive
  const ghost = newKeypair();
  ca.ws.send(datagram(ghost.hex, payload));
  await sleep(300);
  assert(ca.ws.readyState === 1, "A still connected after unknown-dst drop");
  logPass("unknown dst datagram silently dropped");

  // self-datagram forwarded (upstream does not special-case self)
  ca.ws.send(datagram(a.hex, payload));
  const selfRecv = await ca.next();
  assert(selfRecv.tag === T.RelayToClientDatagram, "self-datagram arrives back");
  logPass("self-addressed datagram forwarded (upstream semantics)");

  ca.ws.close();
  cb.ws.close();
}

async function testEndpointGone() {
  const a = newKeypair();
  const b = newKeypair();
  const { c: ca } = await handshake(a);
  const { c: cb } = await handshake(b);

  ca.ws.send(datagram(b.hex, new TextEncoder().encode("hi")));
  await cb.next(); // B gets the datagram (establishes sent_to)

  ca.ws.close();
  const gone = await cb.next();
  assert(gone.tag === T.EndpointGone, "B receives EndpointGone");
  assert(Buffer.from(gone.payload).toString("hex") === a.hex, "gone key is A");
  logPass("EndpointGone broadcast to sent_to peers on disconnect");
  cb.ws.close();
}

async function testPingPong() {
  const kp = newKeypair();
  const { c } = await handshake(kp);
  const payload = new Uint8Array(8).fill(0x42);
  c.ws.send(ping(payload));
  const resp = await c.next();
  assert(resp.tag === T.Pong, "server echoes Pong");
  assert(Buffer.from(resp.payload).equals(Buffer.from(payload)), "pong echoes payload");
  logPass("client Ping → server Pong echo");
  c.ws.close();
}

async function testServerKeepalivePing() {
  const kp = newKeypair();
  const { c } = await handshake(kp);
  // Server pings within 15-20s; we must answer with Pong.
  const deadline = Date.now() + 25_000;
  let answered = false;
  while (Date.now() < deadline) {
    const resp = await c.nextTimeout(2000);
    if (resp === null) continue; // no frame in the window; re-check deadline
    if (resp.tag === T.Ping) {
      assert(resp.payload.length === 8, "server ping has 8-byte payload");
      c.ws.send(pong(resp.payload));
      answered = true;
      break;
    }
  }
  assert(answered, "server sent keepalive Ping within 25s");
  await sleep(1500);
  assert(c.ws.readyState === 1, "connection stays open after answering pong");
  logPass("server keepalive Ping answered with Pong, connection stays alive");
  c.ws.close();
}

async function testDuplicateEndpointId() {
  const kp = newKeypair();
  const { c: a1 } = await handshake(kp);
  const { c: a2 } = await handshake(kp);
  const status = await a1.next();
  assert(status.tag === T.Status, "old connection gets Status frame");
  assert(status.payload[0] === 1, "Status = SameEndpointIdConnected");
  logPass("duplicate endpoint id: old connection demoted with Status(1)");

  a2.ws.close(); // active (a2) drops → promote a1
  const healthy = await a1.next();
  assert(healthy.tag === T.Status, "promoted connection gets Status");
  assert(healthy.payload[0] === 0, "Status = Healthy");
  logPass("promotion on active-drop: Status(0) Healthy");
  a1.ws.close();
}

async function testAuthEnforced() {
  const kp = newKeypair();
  const c = connect(kp);
  await c.opened;
  await c.next(); // challenge
  c.ws.send(datagram(kp.hex, new TextEncoder().encode("x"))); // before ClientAuth
  const { code } = await c.closed;
  assert(code === 1008, `unauthenticated datagram → closed 1008, got ${code}`);
  logPass("unauthenticated datagram rejected");
}

async function testSubprotocolNegotiation() {
  const kp = newKeypair();
  // v2 offered → v2 negotiated
  const c = connect(kp, { subprotocol: "iroh-relay-v2,iroh-relay-v1" });
  await c.opened;
  assert(c.ws.protocol === "iroh-relay-v2", "negotiated iroh-relay-v2");
  c.ws.close();
  // garbage subprotocol → 400
  const bad = new WebSocket(RELAY, "not-a-version");
  const code = await new Promise((resolve) => bad.on("unexpected-response", (_r, res) => resolve(res.statusCode)));
  assert(code === 400, `bad subprotocol → 400, got ${code}`);
  logPass("subprotocol negotiation (v2 picked; garbage → 400)");
}

async function testUpgradeValidation() {
  const { status, body } = await new Promise((resolve, reject) => {
    const req = http.request(
      WS_URL.replace("ws://", "http://") + "/relay",
      { headers: { Upgrade: "websocket" } },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert(status === 400, `missing ws headers → 400, got ${status} (${body})`);
  const probe = await fetch(WS_URL.replace("ws://", "http://") + "/ping");
  assert(probe.status === 200, "/ping → 200 (native, no Origin)");
  assert(probe.headers.get("access-control-allow-origin") === null, "no ACAO for Origin-less probe");
  logPass("upgrade validation + /ping probe");
}

async function testOriginAllowlist() {
  const url = new URL(RELAY);
  const proto = "iroh-relay-v2";

  // allowed browser origin → upgrade succeeds
  const good = new WebSocket(url.toString(), proto, {
    headers: { Origin: "https://app.accio.blue" },
  });
  await new Promise((resolve, reject) => {
    good.on("open", resolve);
    good.on("error", reject);
  });
  good.close();

  // localhost dev origin → upgrade succeeds
  const dev = new WebSocket(url.toString(), proto, {
    headers: { Origin: "http://localhost:8080" },
  });
  await new Promise((resolve, reject) => {
    dev.on("open", resolve);
    dev.on("error", reject);
  });
  dev.close();

  // foreign origin → 403
  const bad = new WebSocket(url.toString(), proto, {
    headers: { Origin: "https://evil.example" },
  });
  const code = await new Promise((resolve) =>
    bad.on("unexpected-response", (_r, res) => resolve(res.statusCode)),
  );
  assert(code === 403, `foreign Origin → 403, got ${code}`);

  // /ping: allowed origin echoed in ACAO, foreign origin rejected
  const base = WS_URL.replace("ws://", "http://");
  const goodPing = await fetch(base + "/ping", {
    headers: { Origin: "https://relay0.iroh.accio.blue" },
  });
  assert(goodPing.status === 200, "allowed /ping → 200");
  assert(
    goodPing.headers.get("access-control-allow-origin") === "https://relay0.iroh.accio.blue",
    "/ping echoes allowed origin",
  );
  const badPing = await fetch(base + "/ping", { headers: { Origin: "https://evil.example" } });
  assert(badPing.status === 403, `foreign /ping → 403, got ${badPing.status}`);

  logPass("origin allowlist (*.accio.blue + localhost) enforced on /relay and /ping");
}

async function main() {
  const tests = [
    testHandshakePositive,
    testHandshakeNegative,
    testDatagramForward,
    testEndpointGone,
    testPingPong,
    testServerKeepalivePing,
    testDuplicateEndpointId,
    testAuthEnforced,
    testSubprotocolNegotiation,
    testUpgradeValidation,
    testOriginAllowlist,
  ];
  let failed = 0;
  for (const t of tests) {
    try {
      await t();
    } catch (err) {
      failed++;
      console.error(`[x] FAIL — ${t.name}: ${err.message}`);
    }
  }
  console.log(failed === 0 ? "\nloopback: ALL PASS" : `\nloopback: ${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
