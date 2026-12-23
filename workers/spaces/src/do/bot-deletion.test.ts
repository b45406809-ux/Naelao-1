import { describe, expect, it, vi } from "vitest";
import { applyMigrations, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

const DAY = 86_400_000;

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const erase = vi.fn(async (request: Request) => {
    const body = await request.json() as { cursor?: string };
    return Response.json(body.cursor ? { erased: true, hasMore: false } : { erased: true, hasMore: true, nextCursor: "page-2" });
  });
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "bot-deletion-test", AGENTS_WORKER: { fetch: erase } } as never);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('b1','s1','Writer','private','archived','naelao-agent','u1')");
  const call = (method: string, path: string) => space.fetch(new Request(`http://space${path}`, { method }));
  const mark = () => call("POST", "/internal/project-deletion-mark?project_id=b1&erase_tenant_id=t&erase_space_id=s1");
  const row = () => queryOne<{ status: string }>(storage.sql as never, "SELECT status FROM projects WHERE id='b1'")!;
  return { space, call, mark, erase, row, storage };
}

describe("deleting a bot (D03.M2.5)", () => {
  it("restores inside 30 days, with nothing erased", async () => {
    const { call, mark, erase, row, space } = setup();
    expect(await (await mark()).json()).toMatchObject({ marked: true, restorable_until: expect.any(String) });
    expect((await (await call("GET", "/deleted-bots?space_id=s1")).json() as { data: unknown[] }).data).toHaveLength(1);
    await space.alarm();
    expect(erase).not.toHaveBeenCalled();
    expect((await call("POST", "/deleted-bots/b1/restore?space_id=s1")).status).toBe(200);
    expect(row().status).toBe("active");
    expect((await (await call("GET", "/deleted-bots?space_id=s1")).json() as { data: unknown[] }).data).toHaveLength(0);
  });

  it("erases the files after 30 days, page by page, and then cannot be restored", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { call, mark, erase, space } = setup();
      await mark();
      vi.setSystemTime(Date.now() + 31 * DAY);
      expect((await call("POST", "/deleted-bots/b1/restore?space_id=s1")).status).toBe(404);
      await space.alarm();
      await space.alarm();
      await space.alarm();
      expect(erase).toHaveBeenCalledTimes(2);
      expect((await call("POST", "/deleted-bots/b1/restore?space_id=s1")).status).toBe(404);
    } finally { vi.useRealTimers(); }
  });

  it("never erases for the older delete, which scheduled nothing here", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { call, erase, space } = setup();
      await call("POST", "/internal/project-deletion-mark?project_id=b1");
      vi.setSystemTime(Date.now() + 40 * DAY);
      await space.alarm();
      expect(erase).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("after 30 days removes the owner's chats and schedules, leaving customers' and others' chats", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { mark, space, storage } = setup();
      const now = "2026-12-23T00:00:00.000Z";
      for (const [session, endUser, owner] of [["s-own", "u1", "u1"], ["s-customer", "c9", "c9"]] as const) {
        storage.sql.exec("INSERT INTO sessions(id,space_id,tenant_id,end_user_id,metadata,created_at,updated_at) VALUES(?,'s1','t',?,?,?,?)", session, endUser, '{"title":"private"}', now, now);
        storage.sql.exec("INSERT INTO threads(id,space_id,project_id,session_id,title,created_by,created_at,updated_at) VALUES(?,'s1','b1',?,'private',?,?,?)", `t-${session}`, session, owner, now, now);
        storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user','hello',?)", `m-${session}`, session, now);
      }
      await mark();
      vi.setSystemTime(Date.now() + 31 * DAY);
      await space.alarm();
      await space.alarm();
      const count = (session: string) => queryOne<{ n: number }>(storage.sql as never, "SELECT COUNT(*) AS n FROM messages WHERE session_id=?", session)!.n;
      expect(count("s-own")).toBe(0);
      expect(count("s-customer")).toBe(1);
      expect(queryOne(storage.sql as never, "SELECT title FROM threads WHERE id='t-s-own'")).toEqual({ title: "Deleted chat" });
    } finally { vi.useRealTimers(); }
  });
});
