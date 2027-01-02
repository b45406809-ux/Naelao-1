import { describe, expect, it } from "vitest";
import preview from "../../workers/preview/src/index.js";

const ask = async (url: string, headers: Record<string, string> = {}) => {
  let seen: Request | undefined;
  const response = await preview.fetch(new Request(url, { headers }), { AGENTS_WORKER: { fetch: async (request: Request) => { seen = request; return new Response("ok"); } } });
  return { response, seen };
};
const base = "https://preview.example";

describe("the preview address", () => {
  it("passes only app links on, without anything that could pass for Naelao's own headers", async () => {
    const { seen } = await ask(`${base}/p/abc.def/page?x=1`, { "x-naelao-user-id": "someone", cookie: "a=1", accept: "text/html" });
    expect(new URL(seen!.url).pathname + new URL(seen!.url).search).toBe("/preview/abc.def/page?x=1");
    // (The trace adds its own headers; nothing of the caller's beyond the few that are passed.)
    for (const name of ["cookie", "x-naelao-user-id"]) expect(seen!.headers.get(name)).toBeNull();
    expect(seen!.headers.get("accept")).toBe("text/html");
    for (const path of ["/", "/health", "/internal/x", "/p/abc.def/../../internal/x", "/p/abc.def/%2e%2e/%2e%2e/internal"])
      expect((await ask(base + path)).seen).toBeUndefined();
  });

  it("finds a root asset's app from the page that asked for it", async () => {
    const { response } = await ask(`${base}/assets/app.js`, { referer: `${base}/p/abc.def/index.html` });
    expect([response.status, response.headers.get("location")]).toEqual([307, "/p/abc.def/assets/app.js"]);
    expect((await ask(`${base}/assets/app.js`, { referer: "https://elsewhere.example/p/abc.def/" })).response.status).toBe(404);
  });
});
