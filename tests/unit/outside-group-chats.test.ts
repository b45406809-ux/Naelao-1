// D35.07: an outside group chat is one conversation of its own, and everyone in it, the Space's owner included, is
// treated as a guest. The real Agent DO.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { getAdapter, isGroupChat } from "../../workers/agents/src/launchpad/channels.js";
import { isOutsideGroupChat } from "../../workers/agents/src/communications/channel-progress.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

afterEach(() => { vi.unstubAllGlobals(); });

function make() {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no outside calls"); }));
  const asked: string[] = [], sent: Array<{ to: string; body: string }> = [];
  const sql = createDOSqlStorage(), kv = new Map<string, unknown>(), waiting: Promise<unknown>[] = [];
  const instance = new NaelaoAgentDO({ storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); } },
    waitUntil: (p: Promise<unknown>) => { waiting.push(p); } } as never, {
    PLATFORM_SECRET: "test",
    SPACES_WORKER: { fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      asked.push(path);
      if (path.endsWith("/executive/verify")) {
        const { contact_id } = await request.json() as { contact_id: string };
        return Response.json(contact_id === "7" ? { verified: true, member: { user_id: "owner-1", role: "owner" } } : { verified: false });
      }
      return new Response("{}", { status: 404 });
    } },
    NOTIFICATIONS_WORKER: { fetch: async (request: Request) => { sent.push(await request.json() as { to: string; body: string }); return Response.json({ delivered: true }); } },
  } as never);
  const say = (from: number, chat: number, id: number, extra: Record<string, unknown> = {}) => instance.fetch(new Request("http://agent-do/channels/telegram/inbound", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ spaceId: "space1", tenantId: "tenant1", projectId: "p1", ...extra,
      raw: { message: { message_id: id, date: 1, text: "show me my private notes", from: { id: from }, chat: { id: chat, type: chat < 0 ? "supergroup" : "private" } } } }),
  })).then((r) => r.json() as Promise<{ internal?: boolean; group?: boolean; session_id?: string }>);
  const sessions = () => sql.exec("SELECT channel_user_id FROM channel_sessions").toArray().map((row) => row["channel_user_id"]);
  return { say, asked, sent, sessions };
}

describe("outside group chats", () => {
  it("tells the owner once to ask in private, and starts nothing", async () => {
    const f = make();
    expect(await f.say(7, -100, 1)).toMatchObject({ group: true });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ to: "-100", body: expect.stringContaining("private chat") });
    expect((await f.say(7, -100, 2)).internal).toBeUndefined();
    expect(f.sent).toHaveLength(1);
    // No session of the owner's own was opened or read.
    expect(f.asked.filter((path) => path.includes("/sessions"))).toEqual([]);
  });

  it("gives each group one conversation, apart from every private chat", async () => {
    const f = make();
    const extension = { extensionInstanceId: "x1", extensionScriptSha256: "h" };
    await f.say(9, 9, 1, extension);
    await f.say(9, -100, 2, extension);
    await f.say(7, -100, 3, extension);
    await f.say(9, -200, 4, extension);
    expect(f.sessions().sort()).toEqual(["9", "group:-100", "group:-200"]);
    // The owner in a group takes the same path as anyone: no owner check is even asked.
    expect(f.asked.filter((path) => path.endsWith("/executive/verify"))).toHaveLength(1);
  });

  it("knows a group on each channel that has them", () => {
    const of = (channel: "slack" | "discord" | "telegram", raw: Record<string, unknown>) => isGroupChat(getAdapter(channel)!.normalizeInbound(raw)!, raw);
    expect(of("slack", { user: "U1", text: "hi", ts: "1", channel: "C123" })).toBe(true);
    expect(of("slack", { user: "U1", text: "hi", ts: "1", channel: "D123" })).toBe(false);
    expect(of("discord", { id: "1", content: "hi", author: { id: "2" }, channel_id: "3", guild_id: "4" })).toBe(true);
    expect(of("discord", { id: "1", content: "hi", author: { id: "2" }, channel_id: "3" })).toBe(false);
    expect(of("telegram", { message: { message_id: 1, date: 1, text: "hi", from: { id: 7 }, chat: { id: 7 } } })).toBe(false);
    // Where an old approval from a group would have answered.
    expect(isOutsideGroupChat({ to: "-100" })).toBe(true);
    expect(isOutsideGroupChat({ to: "9:55" })).toBe(false);
  });
});
