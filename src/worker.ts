// Worker entry: /ping latency probe + /relay WebSocket-upgrade routing into the
// single hub Durable Object. Effect v4 + Alchemy port of v1 `src/worker.ts`,
// mirroring iroh-relay 1.0.3 http.rs upgrade validation and subprotocol
// negotiation (see research/relay-protocol.md §1.1).
//
// Shape decision R4: a Cloudflare.Worker with an init Effect + fetch handler.
// Validation lives here; the RelayHub DO performs the WS upgrade so it can echo
// Sec-WebSocket-Protocol on its own 101 (R4 Gap 3).

import * as Cloudflare from "alchemy/Cloudflare";
import * as Effect from "effect/Effect";
import { Option } from "effect";
import * as Headers from "effect/unstable/http/Headers";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";

import { RelayHub } from "./hub";
import { isAllowedOrigin } from "./origin";
import { RELAY_PROTOCOL_VERSIONS, negotiateProtocol } from "./protocol";

const RELAY_PATH = "/relay";
const PROBE_PATH = "/ping";
const WEBSOCKET_UPGRADE = "websocket";
const SUPPORTED_WS_VERSION = "13";

export default Cloudflare.Worker(
  "iroh-worker",
  { main: "src/worker.ts", domain: "relay0.iroh.accio.blue" },
  Effect.gen(function* () {
    // init: bind the RelayHub namespace (registers binding + class migration).
    const hubs = yield* RelayHub;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://relay.invalid");

        if (url.pathname === PROBE_PATH) {
          // Latency probe used by iroh net_report. Browser probes need CORS;
          // we echo only origins we allow (native probes send no Origin and
          // need no ACAO header).
          const origin = Headers.get(request.headers, "Origin").pipe(Option.getOrElse(() => ""));
          if (origin && !isAllowedOrigin(origin)) {
            return HttpServerResponse.empty({ status: 403 });
          }
          const headers: Record<string, string> = { "Cache-Control": "no-store" };
          if (origin) headers["Access-Control-Allow-Origin"] = origin;
          return HttpServerResponse.empty({ status: 200, headers });
        }

        if (url.pathname !== RELAY_PATH) {
          return HttpServerResponse.text("Not Found", { status: 404 });
        }

        // --- Origin allowlist (W5): browsers always send Origin on WS upgrades;
        // allow *.accio.blue + loopback dev origins, reject the rest. Native
        // clients (no Origin header) are accepted as-is.
        const origin = Headers.get(request.headers, "Origin").pipe(Option.getOrElse(() => ""));
        if (origin && !isAllowedOrigin(origin)) {
          return HttpServerResponse.text("origin not allowed", { status: 403 });
        }

        // --- WS upgrade validation (mirrors upstream http_server.rs) ---
        const upgrade = Headers.get(request.headers, "Upgrade").pipe(Option.getOrElse(() => ""));
        if (upgrade !== WEBSOCKET_UPGRADE) {
          return HttpServerResponse.text(
            `invalid Upgrade header: value must be ${WEBSOCKET_UPGRADE}`,
            { status: 400 },
          );
        }
        const wsKey = Headers.get(request.headers, "Sec-WebSocket-Key").pipe(Option.getOrElse(() => ""));
        if (!wsKey) {
          return HttpServerResponse.text("missing header: sec-websocket-key", { status: 400 });
        }
        const wsVersion = Headers.get(request.headers, "Sec-WebSocket-Version").pipe(Option.getOrElse(() => ""));
        if (wsVersion !== SUPPORTED_WS_VERSION) {
          return HttpServerResponse.text(
            "unsupported websocket version, only supporting " + SUPPORTED_WS_VERSION,
            {
              status: 400,
              headers: { "Sec-WebSocket-Version": SUPPORTED_WS_VERSION },
            },
          );
        }
        const subprotocols = Headers.get(request.headers, "Sec-WebSocket-Protocol").pipe(Option.getOrElse(() => ""));
        const version = negotiateProtocol(subprotocols);
        if (!version) {
          return HttpServerResponse.text(
            `unsupported relay version: we support ${RELAY_PROTOCOL_VERSIONS.join(", ")}` +
              (subprotocols ? ` but you only provide ${subprotocols}` : ""),
            { status: 400 },
          );
        }

        // --- hand off to the hub DO; it performs the upgrade and echoes the
        // negotiated subprotocol on its 101 (strict clients require it) ---
        return yield* hubs.getByName("hub").fetch(request);
      }),
    };
  }),
);
