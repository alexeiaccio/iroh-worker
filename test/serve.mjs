// Tiny static server for the manual browser check: serves test/browser.html
// plus the @noble/hashes ESM build (needed for blake3 derive_key in the page).
// The page connects to the worker relay over cross-origin WebSocket.
// Usage: node test/serve.mjs
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
// Serve the ESM build of @noble/hashes so relative imports resolve inside the
// browser (noble's CJS files can't run as browser ESM).
const hashesDir = fileURLToPath(new URL("../node_modules/@noble/hashes/esm/", import.meta.url));
const PORT = process.env.PORT ?? 8080;

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
};

http
  .createServer(async (req, res) => {
    try {
      let pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
      let file;
      if (pathname === "/") {
        file = join(root, "browser.html");
      } else if (pathname.startsWith("/hashes/")) {
        file = join(hashesDir, pathname.slice("/hashes/".length));
        // package import map entries drop the .js extension
        if (
          !/\.m?js$/.test(file) &&
          !(await readFile(file).then(() => true).catch(() => false))
        ) {
          file += ".js";
        }
      } else {
        res.writeHead(404).end("not found");
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  })
  .listen(PORT, () => console.log(`browser check server on http://127.0.0.1:${PORT}`));
