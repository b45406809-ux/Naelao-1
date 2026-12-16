// D20.M3.2 (T0-15): broadcasts carry an audience and the WsHubDO delivers only to sockets whose
// identity matches it. An owner-private chat event never reaches a Space admin socket.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WsHubDO } from "../../workers/ws-gateway/src/index";
import { mintInternalTokenV2 } from "../../packages/http/src/internal-token-v2";
import type { WsSessionMeta } from "../../workers/ws-gateway/src/session-meta";

const SECRET = "synthetic-platform-secret";
const TENANT = "tenant-a";
const SPACE = "space-a";

// Real SQLite semantics for the DO's SQL storage so the seq and catch-up buffer behave as in production.
function sqliteExec(db: DatabaseSync) {
  return {
    exec(query: string, ...bindings: unknown[]): Record<string, unknown>[] {
      const statement = db.prepare(query);
      return /^\s*select/i.test(query) ? (statement.all(...(bindings as never[])) as Record<string, unknown>[]) : (statement.run(...(bindings as never[])), []);
    },
  };
}

function makeHub(): WsHubDO {
  return new WsHubDO(
    { storage: { sql: sqliteExec(new DatabaseSync(":memory:")) }, getTags: () => [], getWebSockets: () => [] } as never,
    { ENVIRONMENT: "staging", PLATFORM_SECRET: SECRET, WS_HUB: {} as never, AGENTS_WORKER: {} as never },
  );
}

function socket(meta: WsSessionMeta) {
  return { meta, send: vi.fn(), close: vi.fn() };
}

async function broadcast(hub: WsHubDO, body: unknown): Promise<Response> {
  const text = JSON.stringify(body);
  const token = await mintInternalTokenV2(SECRET, {
    tenantId: TENANT, userId: "", role: "", method: "POST", path: "/broadcast", body: text,
  });
  return hub.fetch(new Request("http://ws-gateway/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": TENANT, "x-naelao-internal-token": token },
    body: text,
  }));
}

function register(hub: WsHubDO, sockets: ReturnType<typeof socket>[]): void {
  const map = (hub as unknown as { sessions: Map<unknown, WsSessionMeta> }).sessions;
  for (const s of sockets) map.set(s, s.meta);
}

const owner = socket({ tenantId: TENANT, spaceId: SPACE, userId: "owner-1" });
const admin = socket({ tenantId: TENANT, spaceId: SPACE, userId: "admin-1" });
const member = socket({ tenantId: TENANT, spaceId: SPACE, userId: "member-1" });
const otherSpace = socket({ tenantId: TENANT, spaceId: "space-b", userId: "owner-1" });
const legacy = socket({ tenantId: TENANT, spaceId: SPACE });

beforeEach(() => { for (const s of [owner, admin, member, otherSpace, legacy]) s.send.mockClear(); });

describe("D20.M3.2 audience filtering in WsHubDO", () => {
  it("delivers an owner-private (bot_owner) event only to the owner socket", async () => {
    const hub = makeHub();
    register(hub, [owner, admin, member, otherSpace, legacy]);
    const response = await broadcast(hub, {
      spaceId: SPACE, event: "chat.excerpt", data: { text: "private" },
      audience: { kind: "bot_owner", ownerUserId: "owner-1" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, sent: 1 });
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(admin.send).not.toHaveBeenCalled();
    expect(member.send).not.toHaveBeenCalled();
    expect(otherSpace.send).not.toHaveBeenCalled();
    expect(legacy.send).not.toHaveBeenCalled();
  });

  it("delivers a chat_participants event only to listed users in the same Space", async () => {
    const hub = makeHub();
    register(hub, [owner, admin, member]);
    await broadcast(hub, {
      spaceId: SPACE, event: "chat.message", data: {},
      audience: { kind: "chat_participants", userIds: ["member-1", "owner-1"] },
    });
    expect(member.send).toHaveBeenCalledTimes(1);
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(admin.send).not.toHaveBeenCalled();
  });

  it("delivers a user event only to that user", async () => {
    const hub = makeHub();
    register(hub, [owner, admin]);
    await broadcast(hub, { spaceId: SPACE, event: "notification.badge", data: {}, audience: { kind: "user", userId: "admin-1" } });
    expect(admin.send).toHaveBeenCalledTimes(1);
    expect(owner.send).not.toHaveBeenCalled();
  });

  it("keeps the Space-wide fan-out when no audience is given (existing callers)", async () => {
    const hub = makeHub();
    register(hub, [owner, admin, member, otherSpace]);
    await broadcast(hub, { spaceId: SPACE, event: "project.updated", data: {} });
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(admin.send).toHaveBeenCalledTimes(1);
    expect(member.send).toHaveBeenCalledTimes(1);
    expect(otherSpace.send).not.toHaveBeenCalled();
  });

  it("refuses a broadcast with no spaceId instead of fanning out to the whole tenant", async () => {
    const hub = makeHub();
    register(hub, [owner, admin, otherSpace]);
    const response = await broadcast(hub, { event: "project.updated", data: {} });
    expect(response.status).toBe(400);
    for (const s of [owner, admin, otherSpace]) expect(s.send).not.toHaveBeenCalled();
  });

  it("refuses an unknown audience kind and delivers nothing", async () => {
    const hub = makeHub();
    register(hub, [owner, admin]);
    const response = await broadcast(hub, { spaceId: SPACE, event: "x", data: {}, audience: { kind: "everyone" } });
    expect(response.status).toBe(400);
    expect(owner.send).not.toHaveBeenCalled();
    expect(admin.send).not.toHaveBeenCalled();
  });

  it("refuses an oversized participant list", async () => {
    const hub = makeHub();
    register(hub, [owner]);
    const userIds = Array.from({ length: 501 }, (_, i) => `u${i}`);
    const response = await broadcast(hub, { spaceId: SPACE, event: "x", data: {}, audience: { kind: "chat_participants", userIds } });
    expect(response.status).toBe(400);
    expect(owner.send).not.toHaveBeenCalled();
  });
});

describe("D20.M3.3 sequenced broadcasts and reconnect catch-up", () => {
  it("stamps every delivered envelope with the per-Space seq", async () => {
    const hub = makeHub();
    register(hub, [owner]);
    await broadcast(hub, { spaceId: SPACE, event: "a", data: 1 });
    await broadcast(hub, { spaceId: SPACE, event: "b", data: 2 });
    expect(owner.send.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([
      { event: "a", data: 1, seq: 1 },
      { event: "b", data: 2, seq: 2 },
    ]);
  });

  it("T0-16: a reconnecting socket replays the missed events in order, filtered by audience", async () => {
    const hub = makeHub();
    register(hub, [owner]);
    await broadcast(hub, { spaceId: SPACE, event: "seen", data: 0 });
    for (let i = 1; i <= 50; i += 1) {
      await broadcast(hub, { spaceId: SPACE, event: "missed", data: i, audience: i % 2 === 0 ? { kind: "bot_owner", ownerUserId: "owner-1" } : undefined });
    }
    const reconnected = socket({ tenantId: TENANT, spaceId: SPACE, userId: "admin-1" });
    const ownerBack = socket({ tenantId: TENANT, spaceId: SPACE, userId: "owner-1" });
    const replay = (hub as unknown as { replayTo: (ws: unknown, meta: WsSessionMeta, last: string) => void }).replayTo.bind(hub);
    replay(reconnected, reconnected.meta, "1");
    replay(ownerBack, ownerBack.meta, "1");
    expect(reconnected.send.mock.calls.map((c) => JSON.parse(c[0] as string).data)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1).filter((n) => n % 2 === 1),
    );
    expect(ownerBack.send.mock.calls.map((c) => JSON.parse(c[0] as string).seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 2));
  });

  it("T0-17: a reconnect beyond the buffer receives resync_required, not a silent gap", async () => {
    const hub = makeHub();
    register(hub, [owner]);
    for (let i = 0; i < 1_005; i += 1) await broadcast(hub, { spaceId: SPACE, event: "tick", data: i });
    const late = socket({ tenantId: TENANT, spaceId: SPACE, userId: "owner-1" });
    (hub as unknown as { replayTo: (ws: unknown, meta: WsSessionMeta, last: string) => void }).replayTo(late, late.meta, "3");
    expect(late.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(late.send.mock.calls[0]![0] as string)).toEqual({ event: "resync_required", data: { spaceId: SPACE, latestSeq: 1_005 } });
  });
});
