import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// Grok Bot-style memory: personal facts stay in the person's private chat; team facts from a
// collaborator wait for the owner's or a manager's review.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "team-memory-test" } as never);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await space.fetch(new Request(`http://space${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> & { data?: Array<Record<string, unknown>> } };
  };
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p1','s1','Launch','public','active','a1','2026-01-01T00:00:00Z')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner1','owner'),('p1','collab1','viewer')");
  return { call, storage };
}

const fact = (attribute: string) => ({ entity: "launch", relation: "date", attribute });
const recall = (call: ReturnType<typeof setup>["call"], query: string) =>
  call("GET", `/projects/p1/memory/facts?q=launch%20date&limit=5&role_rank=3${query}`).then((r) => (r.json.data ?? []).map((row) => row.attribute));

describe("personal and team bot memory", () => {
  it("keeps a fact marked private in an owner chat to that person's owner chats", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "mine", space_id: "s1", project_id: "p1", created_by: "collab1", thread_tier: "tier_4_scratchpad", session_id: "sess-mine" });
    await call("POST", "/threads", { id: "theirs", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "group", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_1_team" });
    const wrote = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1&thread_id=mine&private=true", fact("friday launch date"));
    expect(wrote.json.scope).toBe("personal");
    expect(await recall(call, "&user_id=collab1&thread_id=mine")).toEqual(["friday launch date"]);
    // Runs address the chat by its session id.
    expect(await recall(call, "&user_id=collab1&thread_id=sess-mine")).toEqual(["friday launch date"]);
    expect(await recall(call, "&user_id=collab1&thread_id=group")).toEqual([]);
    expect(await recall(call, "&user_id=owner1&thread_id=theirs")).toEqual([]);
    expect(await recall(call, "")).toEqual([]);
    // A thread id the caller does not own cannot be used to read someone else's personal facts.
    expect(await recall(call, "&user_id=owner1&thread_id=mine")).toEqual([]);
  });

  it("an owner-chat fact without the private mark is bot memory, recallable in a group (D05.M1.2.a)", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "mine", space_id: "s1", project_id: "p1", created_by: "collab1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "group", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_1_team" });
    const wrote = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1&thread_id=mine", fact("friday launch date"));
    expect(wrote.json.scope).toBe("team");
    expect(await recall(call, "&user_id=collab1&thread_id=group")).toEqual(["friday launch date"]);
  });

  it("applies an owner's group-chat fact at once and queues a collaborator's for review", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "group", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_1_team" });
    const owner = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=owner1&thread_id=group", fact("monday launch date"));
    expect(owner.json.scope).toBe("team");
    const collab = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1&thread_id=group", fact("tuesday launch date"));
    expect(collab.status).toBe(202);
    expect(collab.json.status).toBe("pending");
    expect(await recall(call, "&user_id=collab1&thread_id=group")).toEqual(["monday launch date"]);

    expect((await call("GET", "/projects/p1/learnings?viewer_id=collab1")).status).toBe(403);
    const queue = await call("GET", "/projects/p1/learnings?viewer_id=owner1");
    expect(queue.json.data?.map((row) => row.attribute)).toEqual(["tuesday launch date"]);
    expect((await call("POST", `/projects/p1/learnings/${String(collab.json.id)}/approve?viewer_id=collab1`)).status).toBe(403);
    const approved = await call("POST", `/projects/p1/learnings/${String(collab.json.id)}/approve?viewer_id=owner1`);
    expect(approved.json.status).toBe("approved");
    expect(await recall(call, "")).toEqual(["tuesday launch date"]);
    expect((await call("POST", `/projects/p1/learnings/${String(collab.json.id)}/reject?viewer_id=owner1`)).status).toBe(409);
    expect((await call("GET", "/projects/p1/learnings?viewer_id=owner1")).json.data).toEqual([]);
  });

  it("drops a rejected suggestion and keeps system writes as team memory", async () => {
    const { call } = setup();
    const collab = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1", fact("sunday launch date"));
    const rejected = await call("POST", `/projects/p1/learnings/${String(collab.json.id)}/reject?viewer_id=owner1`);
    expect(rejected.json.status).toBe("rejected");
    expect(await recall(call, "")).toEqual([]);
    const system = await call("POST", "/projects/p1/memory/facts?role_rank=0", fact("saturday launch date"));
    expect(system.json.scope).toBe("team");
    expect(await recall(call, "")).toEqual(["saturday launch date"]);
  });

  it("erases a person's personal facts and pending suggestions with their data", async () => {
    const { call, storage } = setup();
    await call("POST", "/threads", { id: "mine", space_id: "s1", project_id: "p1", created_by: "collab1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1&thread_id=mine", fact("friday launch date"));
    await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=collab1", fact("tuesday launch date"));
    expect((await call("DELETE", "/me/data?user_id=collab1")).status).toBeLessThan(300);
    const count = (table: string) => Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).toArray()[0]?.n);
    expect(count("project_facts")).toBe(0);
    expect(count("project_memory_suggestions")).toBe(0);
  });
});
