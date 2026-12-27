import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.03: an empty shared Project has a human owner and a chat, and no Bot route can address it.
describe("P24.03 shared Projects", () => {
  it("creates once per key, lists only to its people, survives restart and is invisible to Bot routes", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const make = () => new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    let space = make();
    const create = (body: unknown) => space.fetch(new Request("https://space/shared-projects", { method: "POST", body: JSON.stringify(body) }));
    const input = { space_id: "s1", title: "Launch", idempotency_key: "k1", created_by: "u1" };
    const first = await create(input);
    expect(first.status).toBe(201);
    const made = await first.json() as { id: string; thread_id: string };
    expect(await (await create(input)).json()).toMatchObject({ id: made.id, thread_id: made.thread_id, created: false });
    expect((await create({ ...input, title: "Other" })).status).toBe(409);

    space = make();
    const list = async (viewer: string) => (await (await space.fetch(new Request(`https://space/shared-projects?space_id=s1&viewer_id=${viewer}`))).json() as { data: unknown[] }).data;
    expect(await list("u1")).toMatchObject([{ id: made.id, title: "Launch", thread_id: made.thread_id }]);
    expect(await list("u2")).toEqual([]);
    const bots = await (await space.fetch(new Request("https://space/projects?space_id=s1&viewer_id=u1"))).json() as { data: unknown[] };
    expect(bots.data).toEqual([]);
    expect((await space.fetch(new Request(`https://space/projects/${made.id}?viewer_id=u1`))).status).toBe(404);

    // P24.09a: a file its bot writes passes through the same file checker as any project's.
    const checked = await space.fetch(new Request("https://space/artifact-validation/check", { method: "POST", body: JSON.stringify({ space_id: "s1", project_id: made.id, path: "/workspace/plan.txt", content: "ship on Friday", work_key: "r1" }) }));
    expect(await checked.json()).toMatchObject({ allowed: true });

    // P24.09d: what its bot notes is kept under the Project and read back; nothing else of the Bot routes opens.
    const facts = `https://space/projects/${made.id}/memory/facts`;
    expect((await space.fetch(new Request(`${facts}?q=&list=true&role_rank=0`))).status).toBe(404);
    const saved = await space.fetch(new Request(`${facts}?role_rank=0&shared_run=1`, { method: "POST", body: JSON.stringify({ entity: "code word", relation: "note", attribute: "PELICAN" }) }));
    expect(saved.status).toBe(201);
    const recalled = await (await space.fetch(new Request(`${facts}?q=&list=true&limit=8&role_rank=0&shared_run=1`))).json() as { data: Array<{ attribute: string }> };
    expect(recalled.data.map((fact) => fact.attribute)).toEqual(["PELICAN"]);

    // P24.09d isolation: the same note name in a second Project stays there, and in neither does it reach the other.
    const birch = await (await create({ ...input, title: "Birch", idempotency_key: "k2" })).json() as { id: string };
    const birchFacts = `https://space/projects/${birch.id}/memory/facts`;
    await space.fetch(new Request(`${birchFacts}?role_rank=0&shared_run=1`, { method: "POST", body: JSON.stringify({ entity: "code word", relation: "note", attribute: "HERON" }) }));
    for (const [url, only] of [[facts, "PELICAN"], [birchFacts, "HERON"]] as const) {
      for (const query of ["q=&list=true", "q=code+word"]) {
        const found = await (await space.fetch(new Request(`${url}?${query}&limit=8&role_rank=0&shared_run=1`))).json() as { data: Array<{ attribute: string }> };
        expect(found.data.map((fact) => fact.attribute)).toEqual([only]);
      }
    }
    expect((await space.fetch(new Request(`${facts}/anything`, { method: "DELETE" }))).status).toBe(404);
    expect((await space.fetch(new Request(`https://space/projects/${made.id}/learnings?viewer_id=u1`))).status).toBe(404);
  });
});

// D20.M3.2: a new message in a shared Project is announced to its people and nobody else.
describe("shared Project chat.message audience", () => {
  it("names the Project's active members", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const sent: Array<{ event: string; audience: unknown }> = [];
    const gateway = { fetch: async (request: Request) => { sent.push(await request.json() as { event: string; audience: unknown }); return new Response("{}"); } };
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24", WS_GATEWAY: gateway } as never);
    const post = (path: string, body: unknown) => space.fetch(new Request(`https://space${path}`, { method: "POST", headers: { "x-naelao-tenant-id": "t1" }, body: JSON.stringify(body) }));
    const made = await (await post("/shared-projects", { space_id: "s1", title: "Launch", idempotency_key: "k1", created_by: "u1" })).json() as { thread_id: string };
    expect((await post("/sessions", { id: "chat-1", space_id: "s1", tenant_id: "t1", thread_id: made.thread_id, end_user_id: "u1" })).status).toBe(201);
    expect((await post("/sessions/chat-1/messages", { role: "user", content: "hello", end_user_id: "u1" })).status).toBeLessThan(300);
    expect(sent.filter((event) => event.event === "chat.message").map((event) => event.audience)).toEqual([{ kind: "chat_participants", userIds: ["u1"] }]);
  });
});
