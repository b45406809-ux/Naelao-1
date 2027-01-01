import { describe, expect, it, vi } from "vitest";
import { applyMigrations, queryAll, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

const HOUR = 3_600_000;

async function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const replies: Array<Record<string, unknown>> = [];
  let answer = 201;
  const agents = vi.fn(async (request: Request) => {
    replies.push(await request.json() as Record<string, unknown>);
    return Response.json(answer === 201 ? { text: "ok" } : { error_code: "no_reply" }, { status: answer });
  });
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24", AGENTS_WORKER: { fetch: agents } } as never);
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member'),('s1','eve','admin')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES('helper','s1','Helper','private','active','naelao-agent','alex')");
  const call = async (path: string, body?: unknown) => {
    const response = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const made = (await call("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" })).body;
  const as = (actor: string) => `?space_id=s1&actor_id=${actor}`;
  const base = `/shared-projects/${made.id}`;
  const join = async (type: "human" | "bot", id: string, accepter: string) => {
    const invited = (await call(`${base}/invitations${as("alex")}`, { principal_type: type, principal_id: id, ...(type === "bot" ? { preset: "read_only" } : {}) })).body;
    await call(`${base}/memberships/${invited.id}/accept${as(accepter)}`, { revision: 1 });
    return invited.id as string;
  };
  await join("bot", "helper", "alex");
  const sam = await join("human", "sam", "sam");
  const create = (actor: string, more: Record<string, unknown> = {}) => call(`${base}/schedules${as(actor)}`,
    { thread_id: made.thread_id, text: "Post the plan", every_minutes: 60, tenant_id: "t", caller_role: "product_end_user", ...more });
  const list = async (actor: string) => (await call(`${base}/schedules${as(actor)}`)).body.data as Array<Record<string, any>>;
  const change = (actor: string, id: string, action: string, body: Record<string, unknown> = {}) => call(`${base}/schedules/${id}/${action}${as(actor)}`, body);
  const messages = () => queryAll<{ content: string; author_id: string }>(storage.sql as never, "SELECT content, author_id FROM messages ORDER BY created_at");
  const startChat = () => call("/sessions", { id: "sess", space_id: "s1", tenant_id: "t", end_user_id: "alex", thread_id: made.thread_id });
  const restart = () => new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24", AGENTS_WORKER: { fetch: agents } } as never);
  const addBot = async (id: string) => {
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by) VALUES(?,'s1',?,'private','active','naelao-agent','alex')", id, id);
    return join("bot", id, "alex");
  };
  return { addBot, restart, space, call, create, list, change, messages, startChat, replies, base, as, sam, refuse: () => { answer = 502; } };
}

describe("P24.11 project schedules", () => {
  it("is for current members, stopped by its creator or the owner, resumed only by its creator", async () => {
    const { create, list, change, call, base, as } = await setup();
    expect((await create("eve")).status).toBe(404);
    expect((await create("sam", { every_minutes: 5 })).body.error_code).toBe("invalid_interval");
    expect((await create("sam", { text: " " })).body.error_code).toBe("invalid_text");
    const made = await create("sam");
    expect(made.status).toBe(201);
    expect(made.body).not.toHaveProperty("tenant_id");
    expect(made.body).toMatchObject({ created_by: "sam", bot_id: "helper", status: "active" });
    expect((await call(`${base}/schedules${as("eve")}`)).status).toBe(404);
    expect((await list("alex"))[0]).not.toHaveProperty("tenant_id");
    expect((await change("alex", made.body.id, "pause")).body.status).toBe("paused");
    expect((await change("alex", made.body.id, "resume")).status).toBe(403);
    expect((await change("sam", made.body.id, "resume")).body.status).toBe("active");
    for (let n = 1; n < 10; n++) expect((await create("sam")).status).toBe(201);
    expect((await create("sam")).body.error_code).toBe("too_many_schedules");
  });

  it("posts and asks once per due time, without a backlog, and pauses after three failures", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") });
    try {
      const { space, create, list, messages, startChat, replies, refuse } = await setup();
      await startChat();
      await create("sam");
      await space.alarm();
      expect(replies).toHaveLength(0);
      vi.setSystemTime(Date.now() + 5 * HOUR + 60_000); // five times missed: one run
      await space.alarm();
      await space.alarm();
      expect(replies).toEqual([expect.objectContaining({ user_id: "sam", bot_id: "helper", text: "Post the plan" })]);
      expect(messages()).toEqual([{ content: "Post the plan", author_id: "sam" }]);
      expect((await list("sam"))[0]!.next_at).toBeGreaterThan(Date.now());
      refuse();
      for (let n = 0; n < 4; n++) { vi.setSystemTime(Date.now() + HOUR); await space.alarm(); }
      expect(replies).toHaveLength(4);
      expect((await list("sam"))[0]).toMatchObject({ status: "paused", reason: "no_reply", failures: 3 });
    } finally { vi.useRealTimers(); }
  });

  it("opens a Project chat nobody has typed in yet, and posts there", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") });
    try {
      const { space, create, messages, replies } = await setup();
      await create("sam");
      vi.setSystemTime(Date.now() + HOUR + 60_000);
      await space.alarm();
      expect(replies).toHaveLength(1);
      expect(messages()).toEqual([{ content: "Post the plan", author_id: "sam" }]);
    } finally { vi.useRealTimers(); }
  });

  it("runs once after a restart, with one message", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") });
    try {
      const { restart, create, messages, replies } = await setup();
      await create("sam");
      vi.setSystemTime(Date.now() + HOUR + 60_000);
      await restart().alarm();
      await restart().alarm();
      expect(replies).toHaveLength(1);
      expect(messages()).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("pauses at once when its creator is removed or the Project archived, and restoring does not resume it", async () => {
    const { create, list, call, base, as, sam, startChat } = await setup();
    await startChat();
    await create("sam");
    await create("alex");
    await call(`${base}/memberships/${sam}/remove${as("alex")}`, { revision: 2 });
    expect((await list("alex")).map((s) => [s.created_by, s.status]).sort()).toEqual([["alex", "active"], ["sam", "paused"]]);
    await call(`${base}/archive${as("alex")}`, {});
    await call(`${base}/restore${as("alex")}`, {});
    expect((await list("alex")).map((s) => s.status)).toEqual(["paused", "paused"]);
  });
});

describe("P24.11 reassigning a paused job", () => {
  it("moves it to another bot only when its creator says so, and keeps the old one if refused", async () => {
    const { create, change, list, addBot } = await setup();
    const made = (await create("sam")).body;
    await change("sam", made.id, "pause");
    expect((await change("sam", made.id, "resume", { bot_id: "stranger" })).status).not.toBe(200);
    expect((await list("sam"))[0]).toMatchObject({ bot_id: "helper", status: "paused" });
    await addBot("second");
    expect((await change("alex", made.id, "resume", { bot_id: "second" })).status).toBe(403);
    expect((await change("sam", made.id, "resume", { bot_id: "second" })).body.status).toBe("active");
    expect((await list("sam"))[0]).toMatchObject({ bot_id: "second", status: "active" });
  });
});

describe("a schedule whose creator left the Space", () => {
  it("pauses and posts nothing", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") });
    try {
      const { space, create, list, messages, startChat, replies } = await setup();
      await startChat();
      await create("sam");
      await space.fetch(new Request("https://space/members/sam?space_id=s1", { method: "DELETE" }));
      vi.setSystemTime(Date.now() + HOUR + 60_000);
      await space.alarm();
      expect(replies).toHaveLength(0);
      expect(messages()).toEqual([]);
      expect((await list("alex"))[0]).toMatchObject({ status: "paused", reason: "creator_left_space" });
    } finally { vi.useRealTimers(); }
  });
});
