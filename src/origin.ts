// Origin allowlist for the relay (ticket W5).
//
// The relay is a public Worker, so any website could point a browser iroh app
// at it and ride its bandwidth. A browser always sends an `Origin` header on a
// WebSocket upgrade, so we accept only origins we control — the `*.accio.blue`
// deployment (incl. the apex) plus loopback origins for local development.
//
// Native iroh clients (Rust, `RelayMode::Custom`) send no `Origin` header and
// are accepted as-is; this is a browser-enforced guardrail, not authentication
// — a non-browser client can trivially spoof Origin.

const ALLOWED_APEX = "accio.blue";
const ALLOWED_SUFFIX = ".accio.blue";

// Local development origins (wrangler dev + test/serve.mjs browser check).
const DEV_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"]);

/**
 * Whether a request's `Origin` header may use the relay.
 *
 * - `undefined`/empty → true: native clients send no Origin.
 * - `https://accio.blue` or any `*.accio.blue` host → true (deployment).
 * - loopback hosts (`localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`) → true (dev).
 * - anything else (foreign sites, the literal `"null"` origin, garbage) → false.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // native client
  if (origin === "null") return false; // sandboxed/file: not a real web origin
  let hostname: string;
  try {
    hostname = new URL(origin).hostname;
  } catch {
    return false; // not a parseable URL origin
  }
  if (hostname === ALLOWED_APEX || hostname.endsWith(ALLOWED_SUFFIX)) return true;
  return DEV_HOSTS.has(hostname);
}
