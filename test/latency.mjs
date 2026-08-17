// Latency measurement: handshake (connect→confirmed) and A→B datagram forward,
// through a running wrangler dev instance.
// Usage: WS_URL=ws://127.0.0.1:8787 node test/latency.mjs
import WebSocket from "ws";
import { newKeypair, clientAuth, datagram, parse } from "./helpers.mjs";

const WS_URL = process.env.WS_URL ?? "ws://127.0.0.1:8787";
const RELAY = `${WS_URL}/relay`;
const N = 200;

async function connect(keypair) {
  const ws = new WebSocket(RELAY, ["iroh-relay-v2", "iroh-relay-v1"]);
  const queue = [];
  const waiters = [];
  ws.on("message", (data) => {
    const frame = parse(new Uint8Array(data));
    const w = waiters.shift();
    if (w) w(frame);
    else queue.push(frame);
  });
  const next = () =>
    new Promise((r) => (queue.length ? r(queue.shift()) : waiters.push(r)));
  await new Promise((res, rej) => {
    ws.on("open", res);
    ws.on("error", rej);
  });
  return { ws, next };
}

async function handshake(keypair) {
  const c = await connect(keypair);
  const ch = await c.next();
  c.ws.send(clientAuth(keypair, ch.payload));
  await c.next();
  return c;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function measure() {
  const aKey = newKeypair();
  const bKey = newKeypair();

  // handshake latency
  const hsTimes = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await handshake(newKeypair());
    hsTimes.push(performance.now() - t0);
  }

  const ca = await handshake(aKey);
  const cb = await handshake(bKey);
  const payload = new Uint8Array(64);

  // warmup
  for (let i = 0; i < 5; i++) {
    ca.ws.send(datagram(bKey.hex, payload));
    await cb.next();
  }

  // forward latency: A→B one-way
  const fwd = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    ca.ws.send(datagram(bKey.hex, payload));
    const frame = await cb.next();
    fwd.push(performance.now() - t0);
    if (frame.tag !== 6) {
      throw new Error(`unexpected frame tag ${frame.tag}`);
    }
  }

  // round-trip (A→B→A) latency
  const rtt = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    ca.ws.send(datagram(bKey.hex, payload));
    await cb.next();
    cb.ws.send(datagram(aKey.hex, payload));
    await ca.next();
    rtt.push(performance.now() - t0);
  }

  ca.ws.close();
  cb.ws.close();

  const sort = (a) => [...a].sort((x, y) => x - y);
  const hs = sort(hsTimes);
  const f = sort(fwd);
  const r = sort(rtt);
  const fmt = (arr, p) => arr.length ? `${percentile(arr, p).toFixed(2)}ms` : "n/a";
  console.log(`samples: handshake=${hs.length} forward=${f.length} rtt=${r.length}`);
  console.log(`handshake:  p50=${fmt(hs, 50)} p99=${fmt(hs, 99)}`);
  console.log(`A→B fwd:    p50=${fmt(f, 50)} p99=${fmt(f, 99)}`);
  console.log(`A→B→A rtt:  p50=${fmt(r, 50)} p99=${fmt(r, 99)}`);
}

measure().catch((err) => {
  console.error("latency test failed:", err.message);
  process.exit(1);
});