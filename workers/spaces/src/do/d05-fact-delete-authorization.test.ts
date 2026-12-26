import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

// D05.8.3 fact delete authorization. A personal fact (owner_user_id set) belongs to the person
// whose private chat produced it; a team fact (owner_user_id NULL) is governed by the role rank.
// The role rank alone must not let one member delete another member's personal fact (IDOR).
async function harness() {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "fact-delete-authz-test" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Test','business',0)");
  storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES('project','space','Test')");
  storage.sql.exec(`INSERT INTO project_facts(id,project_id,entity,relation,attribute,required_role_rank,owner_user_id,created_at,updated_at)
    VALUES('alice-personal','project','alice','prefers','tea',0,'alice',1,1),
          ('team-fact','project','team','uses','crm',0,NULL,1,1)`);
  const remaining = () => (storage.sql.exec("SELECT id FROM project_facts WHERE project_id='project' ORDER BY id").toArray() as Array<{ id: string }>).map((row) => row.id);
  const deleteFact = (id: string, query: string) => space.fetch(new Request(
    `http://space/projects/project/memory/facts/${id}?${query}`,
    { method: "DELETE" },
  ));
  const editFact = (id: string, query: string, attribute: string) => space.fetch(new Request(
    `http://space/projects/project/memory/facts/${id}?${query}`,
    { method: "PATCH", body: JSON.stringify({ attribute }) },
  ));
  const read = (id: string) => (storage.sql.exec("SELECT attribute FROM project_facts WHERE id=?", id).toArray()[0] as { attribute: string }).attribute;
  return { deleteFact, editFact, read, remaining };
}

describe("project fact delete authorization (D05.8.3)", () => {
  it("does not let another member delete a personal fact by role rank alone", async () => {
    const { deleteFact, remaining } = await harness();
    const response = await deleteFact("alice-personal", "role_rank=3&user_id=bob");
    expect(response.status).toBe(403);
    expect(remaining()).toEqual(["alice-personal", "team-fact"]);
  });

  it("fails closed when a personal fact is deleted without a caller identity", async () => {
    const { deleteFact, remaining } = await harness();
    const response = await deleteFact("alice-personal", "role_rank=3");
    expect(response.status).toBe(403);
    expect(remaining()).toEqual(["alice-personal", "team-fact"]);
  });

  it("lets the owner delete their own personal fact", async () => {
    const { deleteFact, remaining } = await harness();
    const response = await deleteFact("alice-personal", "role_rank=0&user_id=alice");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(remaining()).toEqual(["team-fact"]);
  });

  it("keeps team facts governed by the role rank", async () => {
    const { deleteFact, remaining } = await harness();
    const response = await deleteFact("team-fact", "role_rank=0&user_id=bob");
    expect(response.status).toBe(200);
    expect(remaining()).toEqual(["alice-personal"]);
  });
});

describe("project fact correction (D05.M7.1)", () => {
  it("changes the value for those who could delete it, and nobody else", async () => {
    const { editFact, read } = await harness();
    expect((await editFact("alice-personal", "role_rank=3&user_id=bob", "coffee")).status).toBe(403);
    expect(read("alice-personal")).toBe("tea");
    expect((await editFact("alice-personal", "role_rank=1&user_id=alice", "coffee")).status).toBe(200);
    expect(read("alice-personal")).toBe("coffee");
    expect((await editFact("team-fact", "role_rank=1&user_id=bob", "  ")).status).toBe(400);
    expect((await editFact("missing", "role_rank=1&user_id=bob", "x")).status).toBe(404);
  });
});
