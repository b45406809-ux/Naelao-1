// Fixture HTTP server for T1 browser tests. Serves this folder plus two dynamic pages.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml" };
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function startFixtureSite() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    requests.push(url.pathname + url.search);
    if (url.pathname === "/search") {
      res.writeHead(200, { "content-type": TYPES[".html"] });
      res.end(`<!doctype html><title>Results for ${escape(url.searchParams.get("q"))}</title><h1>3 results for "${escape(url.searchParams.get("q"))}"</h1><ul><li>Steel kettle</li><li>Glass kettle</li><li>Travel kettle</li></ul>`);
      return;
    }
    if (url.pathname === "/form-result") {
      res.writeHead(200, { "content-type": TYPES[".html"] });
      res.end(`<!doctype html><title>Order received</title><h1>Order received</h1><p>Name: ${escape(url.searchParams.get("name"))}</p><p>Size: ${escape(url.searchParams.get("size"))}</p>`);
      return;
    }
    const path = /^\/assets\/p\d+\.svg$/.test(url.pathname) ? "/assets/pixel.svg" : url.pathname === "/" ? "/form.html" : url.pathname;
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || !TYPES[extname(file)]) { res.writeHead(404); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)], "cache-control": "no-store" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    port: server.address().port, requests, close: () => new Promise((done) => server.close(done)),
  })));
}
