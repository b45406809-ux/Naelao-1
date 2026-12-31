import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi, afterEach } from "vitest";
import { createClient } from "@naelao/client-sdk";

// D24.M1.4 naming: public resources are `bots` (projects) and `chats` (threads). Type assertions live in
// packages/client-sdk/type-tests and are compiled with tsc; vitest alone never type-checks.

const SDK = new URL("../../packages/client-sdk/", import.meta.url);

describe("client SDK naming (D24-03)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("exposes bots and chats as the public resources, not project or thread names", () => {
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });
    expect(client.bots).toBeDefined();
    expect(client.chats).toBeDefined();
    for (const legacy of ["projects", "threads"]) expect(legacy in client).toBe(false);
  });

  it("type-checks the public naming assertions with tsc", () => {
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    const run = () => execFileSync(process.execPath, [tsc, "-p", "tsconfig.type-tests.json"], { cwd: fileURLToPath(SDK), encoding: "utf8", stdio: "pipe" });
    expect(run).not.toThrow();
    const pkg = JSON.parse(readFileSync(new URL("package.json", SDK), "utf8")) as { scripts: { typecheck: string } };
    expect(pkg.scripts.typecheck).toContain("tsconfig.type-tests.json");
  }, 60_000);

  it("marks the session-addressed resources deprecated in favour of chats", () => {
    const source = readFileSync(new URL("src/index.ts", SDK), "utf8");
    for (const name of ["sessions", "messages"]) {
      expect(source).toMatch(new RegExp(`/\\*\\*(?:(?!\\*/)[\\s\\S])*@deprecated(?:(?!\\*/)[\\s\\S])*\\*/\\s*readonly ${name} =`));
    }
  });

  it("creates a chat under a bot, then sends and reads by chat id", async () => {
    let sessionId: string | null = null;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      calls.push(`${method} ${path} ${String(init?.body ?? "")}`.trim());
      if (path === "/v1/spaces/s/threads") return Response.json({ id: "c1", project_id: "b" }, { status: 201 });
      if (path === "/v1/spaces/s/bots/b/chats/c1") return Response.json({ id: "c1", session_id: sessionId });
      if (path === "/v1/spaces/s/sessions") { sessionId = "ss"; return Response.json({ id: "ss" }, { status: 201 }); }
      if (method === "GET") return Response.json({ data: [{ id: "m1" }] });
      return Response.json({ id: "m1" });
    }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });

    expect(await client.chats.create("s", "b", { title: "Hi" })).toMatchObject({ data: { id: "c1", chat_id: "c1", bot_id: "b" } });
    expect(await client.chats.messages("s", "b", "c1")).toEqual({ data: [] });
    expect(await client.chats.send("s", "b", "c1", "hello")).toMatchObject({ data: { id: "m1" } });
    expect(await client.chats.messages("s", "b", "c1")).toMatchObject({ data: [{ id: "m1" }] });
    expect(calls).toContain('POST /v1/spaces/s/threads {"title":"Hi","project_id":"b"}');
    expect(calls).toContain('POST /v1/spaces/s/sessions {"thread_id":"c1"}');
    expect(calls).toContain('POST /v1/spaces/s/sessions/ss/messages {"content":"hello"}');
    expect(calls.filter((call) => call.startsWith("POST /v1/spaces/s/sessions {"))).toHaveLength(1);
  });

  it("returns the lookup error instead of sending when the chat is not visible", async () => {
    const fetcher = vi.fn(async () => Response.json({ error_code: "not_found", message: "Thread not found" }, { status: 404 }));
    vi.stubGlobal("fetch", fetcher);
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });
    expect(await client.chats.send("s", "b", "c1", "x")).toMatchObject({ status: 404, error: { error_code: "not_found" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps Space and session methods that the run lifecycle still uses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "session-1", space_id: "space-1", status: "active", created_at: "now" } })));
    const result = await createClient({ baseUrl: "https://api.example.test", jwt: "t" }).sessions.create("space-1");
    expect(result).toMatchObject({ data: { id: "session-1" } });
  });
});
