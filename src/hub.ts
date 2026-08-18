// RelayHub — single Cloudflare Durable Object holding the node_id → WebSocket
// map. Effect v4 + Alchemy port of the v1 `src/hub.ts`: identical wire behavior
// (explicit-challenge handshake, datagram/batch forwarding, EndpointGone,
// keepalive, duplicate-id handling), hibernation API, storage-backed `sentTo`.
//
// Spec: .wayfinder/research/relay-protocol.md (v1 effort, frozen at 1.0.3).
// Shape decision R5: two-phase Cloudflare.DurableObject; wire codec stays pure
// (R3); the 101 is built here so `Sec-WebSocket-Protocol` can be echoed (R4 Gap 3).

import * as Cloudflare from "alchemy/Cloudflare";
import * as Effect from "effect/Effect";
import { Option } from "effect";
import * as Headers from "effect/unstable/http/Headers";
import * as HttpBody from "effect/unstable/http/HttpBody";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";

import {
  CHALLENGE_LENGTH,
  FrameType,
  MAX_PACKET_SIZE,
  StatusCode,
  decodeClientAuth,
  decodeDatagramFrame,
  encodeDatagramFrame,
  encodeEndpointGone,
  encodePing,
  encodePingPayload,
  encodePong,
  encodeServerChallenge,
  encodeServerConfirmsAuth,
  encodeServerDeniesAuth,
  encodeStatus,
  fromHex,
  hex,
  importVerifyKey,
  messageToSign,
  negotiateProtocol,
  parseFrame,
  verifySignature,
} from "./protocol";

// Keepalive (upstream: 15s ping + 1-5s jitter, reset on any frame; 5s pong
// deadline counted from the ping). One alarm per DO drives all sockets.
const ALARM_INTERVAL_MS = 5_000;
const PING_INTERVAL_MS = 15_000;
const PING_JITTER_MS = 5_000;
const PONG_TIMEOUT_MS = 5_000;
const ESTABLISH_TIMEOUT_MS = 30_000;

const PEERS_CAP = 256;
const MAX_BATCH_SEGMENTS = 256;

const CLOSE_POLICY_VIOLATION = 1008;
const CLOSE_PROTOCOL_ERROR = 1002;
const CLOSE_GOING_AWAY = 1001;

export interface SocketAttachment {
  wsId: string;
  nodeId: string | null; // 64-char hex, set after ClientAuth
  authed: boolean;
  challenge: Uint8Array | null; // sent with ServerChallenge, needed to verify ClientAuth
  status: "pending" | "active" | "inactive";
  createdAt: number;
  lastFrameAt: number;
  lastPingAt: number;
  pongDeadline: number | null; // set when a Ping is outstanding
}

function freshAttachment(wsId: string): SocketAttachment {
  return {
    wsId,
    nodeId: null,
    authed: false,
    challenge: null,
    status: "pending",
    createdAt: Date.now(),
    lastFrameAt: Date.now(),
    lastPingAt: 0,
    pongDeadline: null,
  };
}

export class RelayHub extends Cloudflare.DurableObject<RelayHub>()(
  "RelayHub",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;

    // Inner init re-runs on every activation (including hibernation wakes), so
    // the in-memory index is rebuilt here from hibernated sockets + storage —
    // exactly the v1 socket-attachment semantics, 1:1.
    return Effect.gen(function* () {
      // nodeId hex -> sockets, active first. Rebuilt from hibernated sockets.
      const byNode = new Map<string, Cloudflare.WebSocket[]>();
      // wsId -> socket
      const byWsId = new Map<string, Cloudflare.WebSocket>();
      // wsId -> live attachment. workerd's deserializeAttachment() returns a
      // fresh object on every call, so the cache guarantees one object per socket.
      const attCache = new Map<string, SocketAttachment>();
      // sender hex -> set of dst hex it has sent to (EndpointGone bookkeeping)
      const sentTo = new Map<string, Set<string>>();

      // Rehydrate from hibernated sockets + storage.
      for (const sock of yield* state.getWebSockets()) {
        const att = sock.deserializeAttachment<SocketAttachment>();
        if (!att) continue;
        attCache.set(att.wsId, att);
        byWsId.set(att.wsId, sock);
        if (att.authed && att.nodeId) {
          const list = byNode.get(att.nodeId) ?? [];
          list.push(sock);
          byNode.set(att.nodeId, list);
        }
      }
      const entries = yield* state.storage.list<string[]>({ prefix: "sentTo:" });
      for (const [key, value] of entries) {
        if (Array.isArray(value)) sentTo.set(key.slice("sentTo:".length), new Set(value));
      }

      const attachment = (ws: Cloudflare.WebSocket): SocketAttachment => {
        const stored = ws.deserializeAttachment<SocketAttachment>();
        if (stored) {
          const cached = attCache.get(stored.wsId);
          if (cached) return cached;
          attCache.set(stored.wsId, stored);
          return stored;
        }
        const fresh = freshAttachment(crypto.randomUUID());
        ws.serializeAttachment(fresh);
        attCache.set(fresh.wsId, fresh);
        return fresh;
      };

      const socketReady = (ws: Cloudflare.WebSocket): boolean => {
        try {
          return ws.ws.readyState === 1;
        } catch {
          return false;
        }
      };

      const sendBytes = (ws: Cloudflare.WebSocket, bytes: Uint8Array): Effect.Effect<void> =>
        ws.send(bytes).pipe(Effect.ignore);

      const closeWith = (ws: Cloudflare.WebSocket, code: number, reason: string): Effect.Effect<void> =>
        ws.close(code, reason).pipe(Effect.ignore);

      const scheduleAlarm = () =>
        state.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS).pipe(Effect.ignore);

      // fire-and-forget persistence of the sentTo map, without blocking the
      // datagram hot path (mirrors v1's `.catch(() => {})`).
      const persistSentTo = (src: string) =>
        state.waitUntil(
          state.storage.put(`sentTo:${src}`, Array.from(sentTo.get(src) ?? [])).pipe(Effect.ignore),
        );

      // ---------------------------------------------------------------------
      // HTTP entry: WS upgrade handoff from the Worker.
      // ---------------------------------------------------------------------

      const fetch = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        // Worker already validated the upgrade; re-derive the negotiated
        // version so we can echo it on the 101 (R4 Gap 3 — Alchemy's
        // Cloudflare.upgrade() accepts no headers, so we build it here).
        const subprotocols = Headers.get(request.headers, "Sec-WebSocket-Protocol").pipe(Option.getOrElse(() => ""));
        const version = negotiateProtocol(subprotocols);
        if (!version) {
          return HttpServerResponse.text("unsupported relay version", { status: 400 });
        }

        const pair = new WebSocketPair() as unknown as [WebSocket, WebSocket];
        const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
        const serverSocket = Cloudflare.fromWebSocket(server);

        const wsId = crypto.randomUUID();
        const att = freshAttachment(wsId);
        att.challenge = crypto.getRandomValues(new Uint8Array(CHALLENGE_LENGTH));
        serverSocket.serializeAttachment(att);
        byWsId.set(wsId, serverSocket);

        yield* state.acceptWebSocket(serverSocket, ["relay"]);
        // Send the challenge immediately after accept (upstream sends it right
        // after the WS upgrade); buffered by workerd until the client socket
        // is handed over.
        yield* serverSocket.send(encodeServerChallenge(att.challenge));
        yield* scheduleAlarm();

        const raw = new Response(null, {
          status: 101,
          webSocket: client,
          headers: { "Sec-WebSocket-Protocol": version },
        });
        return HttpServerResponse.setBody(
          HttpServerResponse.empty({ status: 101 }),
          HttpBody.raw(raw),
        );
      });

      // ---------------------------------------------------------------------
      // Hibernation events
      // ---------------------------------------------------------------------

      const handleMessage = Effect.fn(function* (
        ws: Cloudflare.WebSocket,
        message: string | ArrayBuffer,
      ) {
        const att = attachment(ws);
        att.lastFrameAt = Date.now();
        if (typeof message === "string") {
          // Protocol is binary-only; text frames are skipped upstream too.
          return;
        }
        const data = new Uint8Array(message as ArrayBuffer);
        if (data.byteLength > MAX_PACKET_SIZE + 2) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, "frame too large");
          return;
        }
        let frame;
        try {
          frame = parseFrame(data);
        } catch (err) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, `bad frame: ${(err as Error).message}`);
          return;
        }

        switch (frame.tag) {
          case FrameType.ClientAuth:
            yield* handleClientAuth(ws, frame.payload);
            break;
          case FrameType.ClientToRelayDatagram:
          case FrameType.ClientToRelayDatagramBatch:
            if (!att.authed) {
              yield* closeWith(ws, CLOSE_POLICY_VIOLATION, "not authenticated");
              return;
            }
            yield* handleDatagram(ws, frame.tag, frame.payload);
            break;
          case FrameType.Ping:
            yield* sendBytes(ws, encodePong(frame.payload));
            break;
          case FrameType.Pong:
            if (frame.payload.length === 8) att.pongDeadline = null;
            break;
          default:
            yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, `unexpected frame ${frame.tag} from client`);
            return;
        }
        ws.serializeAttachment(att);
      });

      const handleClientAuth = Effect.fn(function* (
        ws: Cloudflare.WebSocket,
        payload: Uint8Array,
      ) {
        const att = attachment(ws);
        if (att.authed) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, "duplicate ClientAuth");
          return;
        }
        let auth;
        try {
          auth = decodeClientAuth(payload);
        } catch (err) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, `bad ClientAuth: ${(err as Error).message}`);
          return;
        }
        if (!att.challenge) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, "no pending challenge");
          return;
        }
        const key = yield* Effect.promise(() => importVerifyKey(auth.publicKey));
        const ok = yield* Effect.promise(() =>
          verifySignature(key, messageToSign(att.challenge!), auth.signature),
        );
        if (!ok) {
          yield* sendBytes(ws, encodeServerDeniesAuth("signature invalid"));
          yield* closeWith(ws, CLOSE_POLICY_VIOLATION, "auth denied");
          return;
        }
        const nodeId = hex(auth.publicKey);
        att.nodeId = nodeId;
        att.authed = true;
        att.status = "active";
        yield* sendBytes(ws, encodeServerConfirmsAuth());

        const existing = byNode.get(nodeId);
        if (existing && existing.length > 0) {
          // Duplicate endpoint id: demote the old active connection.
          const oldActive = existing[0];
          attachment(oldActive).status = "inactive";
          yield* sendBytes(oldActive, encodeStatus(StatusCode.SameEndpointIdConnected));
        }
        const list = existing ?? [];
        list.unshift(ws);
        byNode.set(nodeId, list);
        ws.serializeAttachment(att);
      });

      const handleDatagram = Effect.fn(function* (
        ws: Cloudflare.WebSocket,
        tag: FrameType,
        payload: Uint8Array,
      ) {
        const isBatch = tag === FrameType.ClientToRelayDatagramBatch;
        let frame;
        try {
          frame = decodeDatagramFrame(payload, isBatch);
        } catch (err) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, `bad datagram: ${(err as Error).message}`);
          return;
        }
        const att = attachment(ws);
        const src = att.nodeId!;
        const dst = hex(frame.key);

        if (isBatch && frame.segmentSize !== null && frame.segmentSize > MAX_BATCH_SEGMENTS) {
          yield* closeWith(ws, CLOSE_PROTOCOL_ERROR, "batch too many segments");
          return;
        }

        // EndpointGone bookkeeping: remember we sent to this dst (bounded).
        let set = sentTo.get(src);
        if (!set) {
          set = new Set();
          sentTo.set(src, set);
        }
        if (set.size < PEERS_CAP) set.add(dst);
        yield* persistSentTo(src);

        // Deliver. Unknown dst -> silent drop (upstream behavior).
        const dstSockets = byNode.get(dst);
        if (!dstSockets || dstSockets.length === 0) return;

        const outTag =
          tag === FrameType.ClientToRelayDatagramBatch
            ? FrameType.RelayToClientDatagramBatch
            : FrameType.RelayToClientDatagram;
        let out: Uint8Array;
        try {
          out = encodeDatagramFrame(
            outTag,
            fromHex(src), // relay→client frames carry the SENDER's key
            frame.ecn,
            frame.segmentSize,
            frame.contents,
          );
        } catch {
          return; // oversized; drop like upstream
        }
        for (const sock of dstSockets) {
          if (socketReady(sock)) yield* sendBytes(sock, out);
        }
      });

      const deregister = Effect.fn(function* (ws: Cloudflare.WebSocket) {
        const att = attachment(ws);
        const wsId = att.wsId;
        byWsId.delete(wsId);
        if (!att.nodeId) {
          if (byWsId.size === 0) yield* state.storage.deleteAlarm().pipe(Effect.ignore);
          return;
        }
        const nodeId = att.nodeId;
        const list = byNode.get(nodeId);
        let wasActive = att.status === "active";
        if (list) {
          // Key removal by wsId, not object identity: after a hibernation wake
          // the maps are rebuilt from getWebSockets(), and the wrapper instance
          // passed to this handler may differ from the one stored in byNode —
          // indexOf(ws) would silently no-op, leaving the closing socket in the
          // list (promotion then sends Status to the closing socket itself and
          // suppresses EndpointGone).
          const idx = list.findIndex((s) => attachment(s).wsId === wsId);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) byNode.delete(nodeId);
        }
        if (wasActive) {
          // Promote the most recent inactive duplicate, if any.
          const remaining = byNode.get(nodeId);
          if (remaining && remaining.length > 0) {
            attachment(remaining[0]).status = "active";
            yield* sendBytes(remaining[0], encodeStatus(StatusCode.Healthy));
            wasActive = false; // endpoint still connected: no EndpointGone
          }
        }
        if (wasActive) {
          yield* broadcastGone(nodeId);
        }
        if (byWsId.size === 0) yield* state.storage.deleteAlarm().pipe(Effect.ignore);
      });

      const broadcastGone = Effect.fn(function* (nodeId: string) {
        const set = sentTo.get(nodeId);
        if (!set) return;
        sentTo.delete(nodeId);
        yield* state.storage.delete(`sentTo:${nodeId}`).pipe(Effect.ignore);
        const gone = encodeEndpointGone(fromHex(nodeId));
        for (const dst of set) {
          const sockets = byNode.get(dst);
          if (!sockets) continue;
          for (const sock of sockets) {
            if (socketReady(sock)) yield* sendBytes(sock, gone);
          }
        }
      });

      const alarm = Effect.gen(function* () {
        const sockets = yield* state.getWebSockets();
        if (sockets.length === 0) {
          yield* state.storage.deleteAlarm().pipe(Effect.ignore);
          return;
        }
        const now = Date.now();
        for (const ws of sockets) {
          const att = attachment(ws);
          if (!att.authed) {
            if (now - att.createdAt > ESTABLISH_TIMEOUT_MS) {
              yield* closeWith(ws, CLOSE_GOING_AWAY, "establish timeout");
            }
            continue;
          }
          if (att.pongDeadline !== null && now > att.pongDeadline) {
            yield* closeWith(ws, CLOSE_GOING_AWAY, "pong timeout");
            continue;
          }
          if (now - att.lastPingAt >= PING_INTERVAL_MS + Math.random() * PING_JITTER_MS) {
            const ping = encodePingPayload();
            yield* sendBytes(ws, encodePing(ping));
            att.lastPingAt = now;
            att.pongDeadline = now + PONG_TIMEOUT_MS;
            ws.serializeAttachment(att);
          }
        }
        yield* scheduleAlarm();
      });

      return {
        fetch,
        webSocketMessage: handleMessage,
        webSocketClose: Effect.fn(function* (ws) {
          void ws;
          yield* deregister(ws);
        }),
        alarm,
      };
    });
  }),
) {}
