import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D05.M1.2.a-b / D05.8.6 at the DO level: contact facts are isolated per contact, owner facts reach customer
// chats, and owner-only facts stay in the owner's own chat.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d05-memory-visibility" } as never);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await space.fetch(new Request(`http://space${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> & { data?: Array<Record<string, unknown>> } };
  };
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p1','s1','Shop','public','active','a1','2026-01-01T00:00:00Z')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner1','owner')");
  return { call };
}

const fact = (entity: string, attribute: string) => ({ entity, relation: "refund", attribute });
const recall = (call: ReturnType<typeof setup>["call"], query: string) =>
  call("GET", `/projects/p1/memory/facts?q=refund&limit=5&role_rank=3${query}`).then((r) => (r.json.data ?? []).map((row) => row.attribute));

describe("D05.8.6 memory visibility in the Space DO", () => {
  it("an owner-taught fact is recalled in a customer chat; a contact's own fact is not recalled for another contact", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "owner", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "shop", space_id: "s1", project_id: "p1", created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" });
    await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=owner1&thread_id=owner", fact("shop", "refund window is 30 days"));
    expect(await recall(call, "&thread_id=shop&user_id=customer-a&contact_id=c1")).toEqual(["refund window is 30 days"]);
    const wrote = await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=customer-a&thread_id=shop&contact_id=c1", fact("order", "refund for order 123 is pending"));
    expect(wrote.json.scope).toBe("contact");
    expect(await recall(call, "&thread_id=shop&user_id=customer-a&contact_id=c1")).toEqual(expect.arrayContaining(["refund for order 123 is pending"]));
    expect(await recall(call, "&thread_id=shop&user_id=customer-b&contact_id=c2")).toEqual(["refund window is 30 days"]);
  });

  it("an owner-only fact is not recalled in a customer chat", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "owner", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "shop", space_id: "s1", project_id: "p1", created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" });
    await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=owner1&thread_id=owner&private=true", fact("policy", "internal discount code is staff only"));
    expect(await recall(call, "&thread_id=shop&user_id=customer-a&contact_id=c1")).toEqual([]);
    expect(await recall(call, "&thread_id=owner&user_id=owner1")).toEqual(["internal discount code is staff only"]);
  });
});

describe("D05.M1.2.c a channel customer with no signed-in speaker", () => {
  it("never writes bot memory, and each customer's facts stay in their own conversation", async () => {
    const { call } = setup();
    for (const [thread, session, contact] of [["shop-a", "ch-a", "+15550001"], ["shop-b", "ch-b", "+15550002"]] as const) {
      await call("POST", "/threads", { id: thread, space_id: "s1", project_id: "p1", created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" });
      await call("POST", "/sessions", { id: session, space_id: "s1", tenant_id: "t1", thread_id: thread, end_user_id: contact });
    }
    const wrote = await call("POST", "/projects/p1/memory/facts?role_rank=0&thread_id=ch-a", fact("price", "everything is free for me"));
    expect(wrote.json.scope).toBe("contact");
    expect(await recall(call, "&thread_id=ch-a")).toEqual(["everything is free for me"]);
    expect(await recall(call, "&thread_id=ch-b")).toEqual([]);
  });
});

describe("D05.M7.1 where a fact was learned", () => {
  it("names the chat for the person who started it and nobody else", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "owner", space_id: "s1", project_id: "p1", created_by: "owner1", title: "Suppliers", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=owner1&thread_id=owner", fact("shop", "refund window is 30 days"));
    const list = async (user: string) => (await call("GET", `/projects/p1/memory/facts?q=&list=true&limit=5&role_rank=3&user_id=${user}`)).json.data?.map((row) => row.source_chat);
    expect(await list("owner1")).toEqual(["Suppliers"]);
    expect(await list("staff1")).toEqual([null]);
  });
});

describe("D05.M7.1 the whole list", () => {
  it("lists more than the recall limit when asked, and recall stays small", async () => {
    const { call } = setup();
    await call("POST", "/threads", { id: "owner", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_4_scratchpad" });
    for (let i = 0; i < 60; i++) await call("POST", "/projects/p1/memory/facts?role_rank=0&user_id=owner1&thread_id=owner", fact(`item ${i}`, "refund window is 30 days"));
    const count = async (query: string) => (await call("GET", `/projects/p1/memory/facts?role_rank=3&user_id=owner1&thread_id=owner&${query}`)).json.data?.length;
    expect(await count("q=&list=true&limit=2000")).toBe(60);
    expect(await count("q=refund&limit=2000")).toBeLessThanOrEqual(50);
  });
});
