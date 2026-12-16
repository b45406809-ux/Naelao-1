import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

// D05.8.7: a learned fact is personal only when the chat is an owner chat (threads.chat_kind),
// not when the legacy tier_4_scratchpad tier says so.
async function harness() {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "memory-chat-kind-test" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Test','business',0)");
  storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES('project','space','Test')");
  storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,thread_tier,chat_kind,created_by,session_id,thread_kind,created_at,updated_at)
    VALUES('owner-thread','space','project','tier_2_task','owner','alice','owner-session','primary',1,1),
          ('group-thread','space','project','tier_4_scratchpad','group','alice','group-session','primary',1,1)`);
  const learn = (threadId: string, userId = "alice") => space.fetch(new Request(
    `http://space/projects/project/memory/facts?user_id=${userId}&thread_id=${threadId}`,
    { method: "POST", body: JSON.stringify({ entity: "alice", relation: "prefers", attribute: "tea" }) },
  ));
  return { learn, storage };
}

describe("memory write scope uses the chat kind (D05.8.7)", () => {
  it("stores a fact learned in an owner chat as bot memory, with its author recorded, whatever its legacy tier", async () => {
    const { learn, storage } = await harness();
    const response = await learn("owner-session");
    expect(await response.json()).toMatchObject({ scope: "team" });
    expect(storage.sql.exec("SELECT owner_user_id, visibility FROM project_facts WHERE project_id='project'").toArray())
      .toEqual([{ owner_user_id: "alice", visibility: "bot" }]);
  });

  it("does not treat a group chat as personal even when its legacy tier is tier_4_scratchpad", async () => {
    const { learn, storage } = await harness();
    const response = await learn("group-session", "bob");
    expect(response.status).toBe(202);
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM project_facts WHERE owner_user_id IS NOT NULL").toArray())
      .toEqual([{ n: 0 }]);
  });
});
