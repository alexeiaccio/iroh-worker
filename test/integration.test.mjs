import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { clientAuth, datagram, datagramOf, newKeypair, parse } from "./helpers.mjs";

// Integration tests against a running `wrangler dev`. Skipped when the server
// is not reachable. Raw WS — same wires as the browser.
const WS_URL = process.env.WS_URL ?? "ws://127.0.0.1:8787";

async function connect(keypair) {
  const ws = new WebSocket(`${WS_URL}/relay`, ["iroh-relay-v2", "iroh-relay-v1"]);
  const queue = [];
  const waiters = [];
  ws.on("message", (data) => {
    const f = parse(new Uint8Array(data));
    const w = waiters.shift();
    if (w) w(f);
    else queue.push(f);
  });
  const next = () =>
    new Promise((r) => (queue.length ? r(queue.shift()) : waiters.push(r)));
  await new Promise((res, rej) => {
    ws.on("open", res);
    ws.on("error", rej);
  });
  return { ws, next };
}

const serverUp = await new Promise((resolve) => {
  const probe = new WebSocket(`${WS_URL}/relay`, ["iroh-relay-v2"]);
  probe.on("open", () => {
    probe.close();
    resolve(true);
  });
  probe.on("error", () => resolve(false));
});

const maybe = serverUp ? describe : describe.skip;

maybe("whole-session loopback through the worker relay", () => {
  it("handshake → datagram round-trip → endpointgone", async () => {
    const a = newKeypair();
    const b = newKeypair();

    const ca = await connect(a);
    const ch = await ca.next();
    expect(ch.tag).toBe(0);
    expect(ch.payload.length).toBe(16);
    ca.ws.send(clientAuth(a, ch.payload));
    expect((await ca.next()).tag).toBe(2); // ServerConfirmsAuth

    const cb = await connect(b);
    const chb = await cb.next();
    cb.ws.send(clientAuth(b, chb.payload));
    expect((await cb.next()).tag).toBe(2);

    const payload = new TextEncoder().encode("vitest integration");
    ca.ws.send(datagram(b.hex, payload));
    const recv = await cb.next();
    expect(recv.tag).toBe(6);
    const d = datagramOf(recv.payload, false);
    expect(d.key).toBe(a.hex);
    expect(Buffer.from(d.contents).equals(Buffer.from(payload))).toBe(true);

    cb.ws.send(datagram(a.hex, payload));
    const back = await ca.next();
    expect(back.tag).toBe(6);

    cb.ws.close();
    const gone = await ca.next();
    expect(gone.tag).toBe(8);
    expect(Buffer.from(gone.payload).toString("hex")).toBe(b.hex);

    ca.ws.close();
  });
});
