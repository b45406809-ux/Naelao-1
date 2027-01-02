// The address running apps are shown on (canvas "Web preview"). It is deliberately not one of Naelao's own:
// an app is someone's code, and must never sit where a Naelao sign-in could reach it. It holds no data and no
// secret; the agents Worker checks the link in the path and answers.
import { traced } from "@naelao/tracing";

interface Env { AGENTS_WORKER: { fetch(request: Request): Promise<Response> } }

const LINK = /^\/p\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)(\/.*)?$/;
const PASSED = ["accept", "accept-language", "content-type", "range"];

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const link = LINK.exec(url.pathname);
    if (link) {
      // Only these headers go on: nothing a caller sends may pass for Naelao's own.
      const headers = new Headers();
      for (const name of PASSED) { const value = request.headers.get(name); if (value) headers.set(name, value); }
      return traced(env.AGENTS_WORKER).fetch(new Request(`http://agents-worker/preview/${link[1]}${link[2] ?? "/"}${url.search}`,
        { method: request.method, headers, ...(request.method === "GET" || request.method === "HEAD" ? {} : { body: request.body }), redirect: "manual" }));
    }
    // A page that asks for "/assets/x.js" means its own app: the page it came from names the link.
    const from = request.headers.get("referer");
    const source = from ? new URL(from) : null;
    const found = source && source.origin === url.origin ? LINK.exec(source.pathname) : null;
    if (found) return new Response(null, { status: 307, headers: { location: `/p/${found[1]}${url.pathname}${url.search}`, "access-control-allow-origin": "*", "cache-control": "no-store" } });
    return new Response("Nothing here. Open an app from the Web preview tab.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
