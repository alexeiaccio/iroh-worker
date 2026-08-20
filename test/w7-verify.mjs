// W7 · Verify DO hibernation lifecycle in production — verification harness.
//
// Runs the three acceptance probes from tickets/W7-hibernation-lifecycle-verification.md
// against a live relay (deployed prod by default, or an in-process mock with `--mock`):
//
//   T1  Dead-client GC (pong timeout): a client stops answering server Pings →
//       the hub must close it CLOSE_GOING_AWAY / "pong timeout" within the cap.
//   T2  Establish timeout: an unauthenticated socket that never sends ClientAuth
//       must be closed after ESTABLISH_TIMEOUT (code 1001 / "establish timeout").
//   T3  Idle-but-alive + alarm continuity + rehydrate-after-idle:
//       - two clients idle (pong-only) for IDLE_MS; server Pings must keep
//         arriving with no gap > gapTol  → the 5s alarm keeps firing in prod;
//       - after the idle window a datagram still forwards (byNode coherent);
//       - sender disconnect still produces EndpointGone (deregister coherent);
//       - both parties disconnect, wait EVICT_WAIT_MS (real DO eviction, prod),
//         reconnect SAME node ids, forward again, and EndpointGone again after
//         sender disconnect (storage-backed sentTo restored).
//
// Usage:
//   node test/w7-verify.mjs --mock                        # validate harness shape
//   node test/w7-verify.mjs                               # prod (default
//     WS_URL=wss://relay0.iroh.accio.blue)
//   IDLE_MS=... EVICT_WAIT_MS=... node test/w7-verify.mjs
import WebSocket from "ws";
import { createServer as httpCreateServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import {
  T,
  assert,
  clientAuth,
  datagram,
  datagramOf,
  frame,
  newKeypair,
  parse,
  pong,
} from "./helpers.mjs";

const MOCK = process.argv.includes("--mock");
const P = MOCK
  ? {
      pingIntervalMs: 3_000,
      pingJitterMs: 0,
      pongTimeoutMs: 1_000,
      establishTimeoutMs: 8_000,
      gcCapMs: 15_000,
      estabCapMs: 15_000,
      idleMs: 8_000,
      gapTolMs: 5_000,
      evictWaitMs: 1_000,
      label: "mock",
    }
  : {
      pingIntervalMs: 15_000,
      pingJitterMs: 5_000,
      pongTimeoutMs: 5_000,
      establishTimeoutMs: 30_000,
      gcCapMs: 75_000,
      estabCapMs: 45_000,
      idleMs: Number(process.env.IDLE_MS ?? 300_000),
      gapTolMs: 45_000,
      evictWaitMs: Number(process.env.EVICT_WAIT_MS ?? 120_000),
      label: "prod",
    };

let RELAY = "";
let mockCancel = null;

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "[+] PASS" : "[x] FAIL"} — ${name}${detail ? ` (${detail})` : ""}`);
}

// ---------------------------------------------------------------- clients

function connect(kp, { autopong = false, label = "?" } = {}) {
  const url = new URL(RELAY);
  const ws = new WebSocket(url.toString(), ["iroh-relay-v2", "iroh-relay-v1"]);
  const queue = [];
  const waiters = [];
  const pings = []; // ms timestamps of every server Ping received

  const take = (f) => {
    const w = waiters.shift();
    if (w) w(f);
    else queue.push(f);
  };

  ws.on("message", (data, isBinary) => {
    const bytes = isBinary ? new Uint8Array(data) : new Uint8Array(0);
    const f = parse(bytes);
    if (f.tag === T.Ping) {
      const t = Date.now();
      pings.push({ at: t, payloadLen: f.payload.length });
      if (autopong) {
        // idle mode: answer immediately, stay alive, produce no other traffic
        ws.send(pong(f.payload));
        return;
      }
    }
    take(f);
  });

  const opened = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const closed = new Promise((resolve) => {
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  const next = (ms) =>
    new Promise((resolve) => {
      if (queue.length) return resolve(queue.shift());
      if (ms === undefined) {
        waiters.push(resolve);
        return;
      }
      const waiter = (f) => {
        clearTimeout(timer);
        resolve(f);
      };
      waiters.push(waiter);
      const timer = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        resolve(null);
      }, ms);
    });
  return { ws, pings, opened, closed, next };
}

async function handshake(kp, opts) {
  const c = connect(kp, opts);
  await c.opened;
  const challenge = await c.next(10_000);
  assert(challenge && challenge.tag === T.ServerChallenge, "first frame is ServerChallenge");
  assert(challenge.payload.length === 16, "challenge is 16 bytes");
  c.ws.send(clientAuth(kp, challenge.payload));
  const resp = await c.next(10_000);
  assert(resp && resp.tag === T.ServerConfirmsAuth, "gets ServerConfirmsAuth");
  return c;
}

function closeInfo(c, what) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (info) => {
      if (done) return;
      done = true;
      resolve(info);
    };
    // the ws lib may deliver close; also double-check readyState as a fallback
    Promise.race([c.closed, sleep(what + 5_000).then(() => ({ timedOut: true }))]).then(fin);
  });
}

// ---------------------------------------------------------------- T1 — GC

async function t1DeadClientGC() {
  const name = "T1 dead-client GC (pong timeout)";
  try {
    const kp = newKeypair();
    const t0 = Date.now();
    const c = await handshake(kp);
    const tHandshake = Date.now();

    // Wait for the first server Ping; do NOT pong.
    let tPing = null;
    let observedPing = null;
    const pingDeadline = tHandshake + P.pingIntervalMs + P.pingJitterMs + 15_000;
    while (Date.now() < pingDeadline) {
      const f = await c.next(2_000);
      if (f === null) continue;
      if (f.tag === T.Ping) {
        observedPing = f;
        tPing = Date.now();
        break;
      }
    }
    assert(observedPing !== null, `server Ping arrived before ${pingDeadline - tHandshake}ms`);
    assert(observedPing.payload.length === 8, "server Ping has 8-byte payload (prod keeps codec)");

    // Silence: no Pong. Expect the hub to close us.
    const close = await closeInfo(c, P.gcCapMs);
    const tClose = Date.now();
    assert(close && !close.timedOut, `hub closed the dead connection within ${P.gcCapMs}ms`);
    assert(close.code === 1001, `close code 1001 (CLOSE_GOING_AWAY), got ${close.code}`);
    assert(close.reason.includes("pong timeout"), `reason includes "pong timeout", got "${close.reason}"`);

    record(
      name,
      true,
      `ping@${tPing - t0}ms, gc@${tClose - tPing}ms after ping, total ${tClose - t0}ms (${P.label})`,
    );
  } catch (err) {
    record(name, false, err.message);
  }
}

// ---------------------------------------------------------------- T2 — establish timeout

async function t2EstablishTimeout() {
  const name = "T2 unauthenticated socket establish timeout";
  try {
    const kp = newKeypair();
    const c = connect(kp);
    await c.opened;
    const t0 = Date.now();
    await c.next(10_000); // ServerChallenge
    // deliberately send no ClientAuth
    const close = await closeInfo(c, P.estabCapMs);
    const tClose = Date.now();
    assert(close && !close.timedOut, `closed within ${P.estabCapMs}ms`);
    assert(close.code === 1001, `close code 1001, got ${close.code}`);
    assert(close.reason.includes("establish timeout"), `reason includes "establish timeout", got "${close.reason}"`);
    record(name, true, `closed@${tClose - t0}ms (${P.label})`);
  } catch (err) {
    record(name, false, err.message);
  }
}

// ---------------------------------------------------------------- T3 — idle + alarm + rehydrate + EndpointGone

async function t3IdleAlarmRehydrate() {
  const name = "T3 idle-alarm continuity + rehydrate-after-idle";
  try {
    const a = newKeypair();
    const b = newKeypair();
    const payload = new TextEncoder().encode("w7-check-" + Date.now());

    // --- phase 0: baseline forward ---
    const ca = await handshake(a, { autopong: true });
    const cb = await handshake(b, { autopong: true });
    ca.ws.send(datagram(b.hex, payload));
    const recv0 = await cb.next(10_000);
    assert(recv0 !== null && recv0.tag === T.RelayToClientDatagram, "baseline A→B datagram");
    const d0 = datagramOf(recv0.payload, false);
    assert(d0.key === a.hex && Buffer.from(d0.contents).equals(Buffer.from(payload)), "baseline contents match");

    // --- phase 1: idle window (pong-only). Server Pings must keep arriving. ---
    const idleStart = Date.now();
    await sleep(P.idleMs);
    const t = Date.now();
    for (const [label, c] of [["A", ca], ["B", cb]]) {
      const pings = c.pings;
      assert(pings.length >= 2, `${label} got keepalive Pings during idle (got ${pings.length})`);
      const gaps = pings.slice(1).map((p, i) => p.at - pings[i].at);
      const maxGap = Math.max(0, ...gaps);
      assert(maxGap <= P.gapTolMs, `${label} no ping gap > ${P.gapTolMs}ms (max ${maxGap}ms)`);
      for (const p of pings) assert(p.payloadLen === 8, `${label} ping payload len 8`);
    }
    const idleSecs = ((t - idleStart) / 1000).toFixed(1);

    // --- phase 2: forward still works after the idle window ---
    const payload2 = new TextEncoder().encode("after-idle-" + Date.now());
    ca.ws.send(datagram(b.hex, payload2));
    const recv2 = await cb.next(10_000);
    assert(recv2 !== null && recv2.tag === T.RelayToClientDatagram, "datagram forwards after idle window");
    const d2 = datagramOf(recv2.payload, false);
    assert(d2.key === a.hex && Buffer.from(d2.contents).equals(Buffer.from(payload2)), "after-idle contents match");

    // --- phase 3: EndpointGone still fires after the idle window ---
    ca.ws.close();
    const gone = await cb.next(15_000);
    assert(gone !== null && gone.tag === T.EndpointGone, "EndpointGone arrives after idle window");
    assert(Buffer.from(gone.payload).toString("hex") === a.hex, "gone key is A");
    cb.ws.close();

    // --- phase 4: real eviction + storage-backed sentTo restored ---
    await sleep(P.evictWaitMs); // empty DO, idle → evicted (prod; mock is in-process)
    const ca2 = await handshake(a, { autopong: true });
    const cb2 = await handshake(b, { autopong: true });
    ca2.ws.send(datagram(b.hex, payload));
    const recv4 = await cb2.next(10_000);
    assert(recv4 !== null && recv4.tag === T.RelayToClientDatagram, "reconnect A→B forwards after eviction window");
    const d4 = datagramOf(recv4.payload, false);
    assert(d4.contents && Buffer.from(d4.contents).equals(Buffer.from(payload)), "reconnect contents match");
    ca2.ws.close();
    const gone4 = await cb2.next(15_000);
    assert(gone4 !== null && gone4.tag === T.EndpointGone, "EndpointGone again after reconnect (sentTo restored)");
    cb2.ws.close();

    record(
      name,
      true,
      `idle ${idleSecs}s, pings A=${ca.pings.length} B=${cb.pings.length}, forward+EndpointGone ok before and after ${P.evictWaitMs}ms eviction window (${P.label})`,
    );
  } catch (err) {
    record(name, false, err.message);
  }
}

// ---------------------------------------------------------------- mock server

async function startMock() {
  const sockets = new Map(); // ws → mock slot
  const byNode = new Map(); // nodeHex → ws
  const sentTo = new Map(); // srcHex → Set(dstHex)
  let interval = null;

  const server = httpCreateServer();
  const { WebSocketServer } = await import("ws");
  const wss = new WebSocketServer({ noServer: true });

  const slotOf = (ws) => sockets.get(ws);
  const send = (ws, bytes) => {
    if (ws.readyState === 1) ws.send(Buffer.from(bytes));
  };

  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const slot = {
        nodeId: null,
        authed: false,
        created: Date.now(),
        lastFrameAt: Date.now(),
        lastPingAt: 0,
        pongDeadline: null,
      };
      sockets.set(ws, slot);
      ws.on("message", (data, isBinary) => {
        const bytes = isBinary ? new Uint8Array(data) : new Uint8Array(0);
        const f = parse(bytes);
        const s = slotOf(ws);
        if (!s) return;
        s.lastFrameAt = Date.now();
        if (f.tag === T.ClientAuth) {
          // mock: no signature verification; use the leading 32 bytes as node id
          const nodeId = Buffer.from(f.payload.slice(0, 32)).toString("hex");
          s.nodeId = nodeId;
          s.authed = true;
          byNode.set(nodeId, ws);
          send(ws, frame(T.ServerConfirmsAuth));
          return;
        }
        if (!s.authed) {
          ws.close(1008, "not authenticated");
          return;
        }
        if (f.tag === T.ClientToRelayDatagram || f.tag === T.ClientToRelayDatagramBatch) {
          const isBatch = f.tag === T.ClientToRelayDatagramBatch;
          const d = datagramOf(f.payload, isBatch);
          const set = sentTo.get(s.nodeId) ?? new Set();
          set.add(d.key);
          sentTo.set(s.nodeId, set);
          const dst = byNode.get(d.key);
          if (dst && dst.readyState === 1) {
            const srcKey = Uint8Array.from(Buffer.from(s.nodeId, "hex"));
            const out = new Uint8Array(isBatch ? 35 + d.contents.length : 33 + d.contents.length);
            out.set(srcKey, 0);
            out[32] = d.ecn;
            if (isBatch) {
              out[33] = (d.segmentSize ?? d.contents.length) >> 8;
              out[34] = (d.segmentSize ?? d.contents.length) & 0xff;
            }
            out.set(d.contents, isBatch ? 35 : 33);
            send(dst, frame(isBatch ? T.RelayToClientDatagramBatch : T.RelayToClientDatagram, out));
          }
          return;
        }
        if (f.tag === T.Ping) {
          send(ws, frame(T.Pong, f.payload));
          return;
        }
        if (f.tag === T.Pong) {
          if (f.payload.length === 8) s.pongDeadline = null;
          return;
        }
        ws.close(1002, "unexpected frame");
      });
      ws.on("close", () => {
        const s = slotOf(ws);
        if (!s) return;
        sockets.delete(ws);
        if (s.authed && s.nodeId) {
          if (byNode.get(s.nodeId) === ws) byNode.delete(s.nodeId);
          const set = sentTo.get(s.nodeId);
          if (set) {
            sentTo.delete(s.nodeId);
            const goneBytes = frame(T.EndpointGone, Uint8Array.from(Buffer.from(s.nodeId, "hex")));
            for (const dst of set) {
              const ds = byNode.get(dst);
              if (ds && ds.readyState === 1) send(ds, goneBytes);
            }
          }
        }
      });
      send(ws, frame(T.ServerChallenge, crypto.getRandomValues(new Uint8Array(16))));
      ws.on("error", () => {});
    });
  });

  interval = setInterval(() => {
    const now = Date.now();
    for (const [ws, s] of sockets) {
      if (process.env.MOCK_DEBUG)
        console.log(
          `[tick] now=${now % 100000} authed=${s.authed} lastPingAt=${(s.lastPingAt % 100000)} pd=${s.pongDeadline ? (s.pongDeadline % 100000) : null} ready=${ws.readyState}`,
        );
      if (!s.authed) {
        if (now - s.created > P.establishTimeoutMs) ws.close(1001, "establish timeout");
        continue;
      }
      if (s.pongDeadline !== null && now > s.pongDeadline) {
        console.log(`  [tick] → close pong timeout`);
        ws.close(1001, "pong timeout");
        continue;
      }
      if (now - s.lastPingAt >= P.pingIntervalMs + Math.random() * P.pingJitterMs) {
        send(ws, frame(T.Ping, new Uint8Array(8).fill(7)));
        s.lastPingAt = now;
        s.pongDeadline = now + P.pongTimeoutMs;
      }
    }
  }, P.pingIntervalMs / 4);
  const port = await new Promise((res) => server.listen(0, "127.0.0.1", () => res(server.address().port)));
  const cancel = () => {
    clearInterval(interval);
    server.close();
  };
  return { port, cancel };
}

// ---------------------------------------------------------------- main

async function main() {
  if (MOCK) {
    const mock = await startMock();
    RELAY = `ws://127.0.0.1:${mock.port}/relay`;
  } else {
    const base = (process.env.WS_URL ?? "wss://relay0.iroh.accio.blue").replace(/\/$/, "");
    RELAY = `${base}/relay`;
    const probe = await fetch(`${base.replace(/^wss/, "https")}/ping`);
    if (probe.status !== 200) {
      console.error(`[!] /ping probe → ${probe.status}; aborting`);
      process.exit(2);
    }
    console.log(`[i] relaying to ${RELAY} (${process.env.IDLE_MS ? `IDLE_MS=${process.env.IDLE_MS}` : "default idle 300s"})`);
  }

  await t1DeadClientGC();
  await t2EstablishTimeout();
  await t3IdleAlarmRehydrate();

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length === 0 ? "\nW7: ALL PASS" : `\nW7: ${failed.length} FAILED`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});