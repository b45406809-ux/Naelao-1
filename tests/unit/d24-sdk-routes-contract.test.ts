import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, type NaelaoClient } from "@naelao/client-sdk";

// D24.M1.2 resource coverage: every path the SDK calls must exist in the routes inventory with the same method.

type RouteRow = { worker: string; method: string; path: string };
const routes = (JSON.parse(readFileSync(new URL("../../docs/quality/inventory/routes.json", import.meta.url), "utf8")) as { routes: RouteRow[] }).routes;

function toPattern(route: string): RegExp {
  const escaped = route.split("/").map((segment) => (segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/");
  return new RegExp(`^${escaped}$`);
}

// Known inventory gaps. Each entry is a route the server really serves, but routes.json cannot see it:
// the inventory regex misses manual pathname dispatch (SpaceDO `endsWith("/messages")`) and the router's
// `/platform/plan-classes/*` proxy is a wildcard. Remove an entry when the inventory lists the route.
const KNOWN_INVENTORY_GAPS: Array<{ method: string; pattern: RegExp; reason: string }> = [
  { method: "GET", pattern: /^\/spaces\/[^/]+\/sessions\/[^/]+\/messages$/, reason: "manual dispatch in workers/spaces/src/do/SpaceDO.ts" },
  { method: "POST", pattern: /^\/spaces\/[^/]+\/sessions\/[^/]+\/messages$/, reason: "manual dispatch in workers/spaces/src/do/SpaceDO.ts" },
  { method: "POST", pattern: /^\/platform\/plan-classes\/preview$/, reason: "router wildcard /platform/plan-classes/* (ALL)" },
];

function routeExists(method: string, path: string): boolean {
  // The public SDK paths are mounted under /v1 in the router; the inventory lists mount-relative paths.
  const relative = path.replace(/^\/v1(?=\/)/, "");
  if (routes.some((row) => !row.path.includes("*") && (row.method === method || row.method === "ALL") && toPattern(row.path).test(relative))) return true;
  return KNOWN_INVENTORY_GAPS.some((gap) => gap.method === method && gap.pattern.test(relative));
}

describe("client SDK routes contract (D24-02)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls only paths that exist in routes.json with the same method", async () => {
    const calls: Array<{ method: string; path: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ method: init?.method ?? "GET", path: url.pathname });
      if (url.pathname.endsWith("/chats/chat-1")) return Response.json({ data: { id: "chat-1", session_id: "session-1" } });
      return Response.json({ data: [] });
    }));
    class FakeEventSource { constructor(url: string) { calls.push({ method: "GET", path: new URL(url).pathname }); } }
    vi.stubGlobal("EventSource", FakeEventSource);

    const client: NaelaoClient = createClient({ baseUrl: "https://api.example.test", jwt: "t" });
    await client.spaces.list();
    await client.spaces.get("s");
    await client.spaces.create({ name: "n", space_type_id: "t" });
    await client.spaces.delete("s");
    await client.bots.list("s");
    await client.bots.get("s", "b");
    await client.bots.update("s", "b", { name: "x" });
    await client.chats.list("s", "b");
    await client.chats.get("s", "b", "c");
    await client.chats.create("s", "b");
    await client.chats.messages("s", "b", "chat-1");
    await client.chats.send("s", "b", "chat-1", "hi");
    await client.group.read("s", "b", "chat-1");
    await client.group.post("s", "b", "chat-1", "hi");
    await client.group.members("s", "c");
    await client.group.board.list("s", "b", "c");
    await client.group.board.create("s", "b", "c", { title: "t" });
    await client.group.board.claim("s", "b", "c", "t1");
    await client.group.board.submit("s", "b", "c", "t1", "done");
    await client.group.board.review("s", "b", "c", "t1", "accepted");
    await client.group.board.vote("s", "b", "c", "t1", "approve");
    await client.sessions.list("s");
    await client.sessions.create("s");
    await client.messages.list("s", "ss");
    await client.messages.send("s", "ss", "hi");
    client.messages.stream("s", "ss", "run-1");
    await client.apiKeys.list();
    await client.apiKeys.create({ name: "k" });
    await client.apiKeys.revoke("k1");
    await client.listPlanClasses();
    await client.previewTemplateBilling({ classId: "c", shownPlans: ["p"], markupPct: 0 });

    expect(calls.length).toBeGreaterThanOrEqual(25);
    const unknown = calls.filter((call) => !routeExists(call.method, call.path)).map((call) => `${call.method} ${call.path}`);
    expect(unknown).toEqual([]);
  });
});
