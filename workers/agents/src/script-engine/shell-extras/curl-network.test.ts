import { Bash, InMemoryFs } from "just-bash/browser";
import { describe, expect, it } from "vitest";
import { createCurlNetwork } from "./curl-network.js";

describe("createCurlNetwork", () => {
  it("routes GET and POST through the egress function", async () => {
    const seen: Array<{ url: string; method: string; body: string; type: string | null }> = [];
    const egress = async (request: Request) => {
      seen.push({ url: request.url, method: request.method, body: await request.text(), type: request.headers.get("content-type") });
      return new Response(request.method === "POST" ? '{"ok":true}' : "hello body", { status: 200 });
    };
    const sh = new Bash({ fs: new InMemoryFs(), network: createCurlNetwork(egress) });
    const get = await sh.exec("curl -s https://example.com/x");
    expect(get.stdout).toBe("hello body");
    const post = await sh.exec(`curl -s -X POST -d '{"a":1}' -H 'content-type: application/json' https://e.com`);
    expect(post.stdout).toBe('{"ok":true}');
    expect(seen[0]).toMatchObject({ url: "https://example.com/x", method: "GET" });
    expect(seen[1]).toMatchObject({ url: "https://e.com/", method: "POST", body: '{"a":1}', type: "application/json" });
  });
  it("follows redirects through egress and surfaces egress denials", async () => {
    const urls: string[] = [];
    const egress = async (request: Request) => {
      urls.push(request.url);
      if (request.url.includes("169.254")) throw new Error("blocked by egress firewall");
      return request.url.endsWith("/a") ? new Response(null, { status: 302, headers: { location: "https://e.com/b" } }) : new Response("final");
    };
    const sh = new Bash({ fs: new InMemoryFs(), network: createCurlNetwork(egress) });
    expect((await sh.exec("curl -sL https://e.com/a")).stdout).toBe("final");
    expect(urls).toEqual(["https://e.com/a", "https://e.com/b"]);
    const denied = await sh.exec("curl -sS http://169.254.169.254/latest");
    expect(denied.exitCode).not.toBe(0);
    expect(denied.stderr).toContain("blocked by egress firewall");
  });
});
