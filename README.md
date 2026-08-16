# iroh-worker

An experimental **iroh relay for Cloudflare Workers**: reimplement the relay
server side of the iroh relay protocol in TypeScript, on Workers + Durable
Objects, so any browser-based iroh app can route its WebSocket traffic through
a Worker instead of n0's public relay.

Motivated by the Spectre Pocket sync work (2026-08-16): n0's `dns.iroh.link`
pkarr server CORS-blocks browser publishes, and browser↔browser docs sync over
the n0 public relay is unreliable (iroh-docs 0.101 wasm). A first-party,
self-hostable relay on Workers is a general fix for any iroh-in-browser app.

Planning tracker: `.wayfinder/` (map + tickets).
