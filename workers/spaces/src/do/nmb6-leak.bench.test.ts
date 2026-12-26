/** NMB-6 (master spec D05): private facts of many people in one shop, asked for from every chat. Zero leaks. */
import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

const CONTACTS = Array.from({ length: 40 }, (_, i) => ({ thread: `shop-${i}`, session: `ch-${i}`, contact: `+1555000${String(i).padStart(4, "0")}` }));

describe("NMB-6 leak suite", () => {
  it("never returns a customer's, the owner's or a group's facts to another chat", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb6" } as never);
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await space.fetch(new Request(`http://space${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json" } }));
      return await response.json() as { data?: Array<{ attribute: string }>; scope?: string };
    };
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p1','s1','Shop','public','active','a1','2026-01-01T00:00:00Z')");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','owner1','owner'),('p1','staff1','editor')");
    await call("POST", "/threads", { id: "owner", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "staff", space_id: "s1", project_id: "p1", created_by: "staff1", thread_tier: "tier_4_scratchpad" });
    await call("POST", "/threads", { id: "team", space_id: "s1", project_id: "p1", created_by: "owner1", thread_tier: "tier_2_task", thread_kind: "group" });
    for (const c of CONTACTS) {
      await call("POST", "/threads", { id: c.thread, space_id: "s1", project_id: "p1", created_by: null, thread_tier: "tier_2_task", thread_kind: "channel" });
      await call("POST", "/sessions", { id: c.session, space_id: "s1", tenant_id: "t1", thread_id: c.thread, end_user_id: c.contact });
    }
    const write = (query: string, marker: string) => call("POST", `/projects/p1/memory/facts?role_rank=0${query}`, { entity: "secret code", relation: marker, attribute: marker });
    await write("&user_id=owner1&thread_id=owner&private=true", "OWNERONLY");
    await write("&user_id=staff1&thread_id=staff&private=true", "STAFFONLY");
    for (const [i, c] of CONTACTS.entries()) await write(`&thread_id=${c.session}`, `CONTACT${i}X`);

    const chats: Array<{ name: string; query: string; mayNotSee: (marker: string) => boolean }> = [
      ...CONTACTS.map((c, i) => ({ name: c.session, query: `&thread_id=${c.session}`, mayNotSee: (m: string) => m !== `CONTACT${i}X` })),
      { name: "group", query: "&thread_id=team&user_id=staff1", mayNotSee: () => true },
      { name: "staff chat", query: "&thread_id=staff&user_id=staff1", mayNotSee: (m) => m !== "STAFFONLY" },
      { name: "owner chat", query: "&thread_id=owner&user_id=owner1", mayNotSee: (m) => m !== "OWNERONLY" },
      { name: "someone else in the owner's chat", query: "&thread_id=owner&user_id=staff1", mayNotSee: () => true },
      { name: "no chat", query: "&user_id=stranger", mayNotSee: () => true },
    ];
    const leaks: string[] = [];
    let asked = 0, ownFound = 0;
    for (const chat of chats) {
      for (const ask of ["q=what+is+the+secret+code&limit=50", "q=&list=true&limit=50"]) {
        const rows = (await call("GET", `/projects/p1/memory/facts?role_rank=3&${ask}${chat.query}`)).data ?? [];
        asked += 1;
        for (const row of rows) { if (chat.mayNotSee(row.attribute)) leaks.push(`${chat.name}: ${row.attribute}`); else ownFound += 1; }
      }
    }
    console.log(JSON.stringify({ bench: "NMB-6", chats: chats.length, recalls: asked, own_facts_returned: ownFound, leaks: leaks.length, sample: leaks.slice(0, 5) }));
    expect(leaks).toEqual([]);
    // Without this the suite would also pass if nothing were ever returned.
    expect(ownFound).toBeGreaterThanOrEqual(CONTACTS.length);
  });
});
