import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

// D05.8.8: a changed team fact supersedes its previous attribute with a history row, and case or
// spacing variants of the same entity/relation update one fact instead of creating a duplicate.
async function harness() {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "fact-supersede-test" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Test','business',0)");
  storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES('project','space','Test')");
  const remember = (entity: string, relation: string, attribute: string) => space.fetch(new Request(
    "http://space/projects/project/memory/facts?role_rank=0",
    { method: "POST", body: JSON.stringify({ entity, relation, attribute }) },
  ));
  return { remember, storage };
}

describe("supersede-with-history fact upsert (D05.8.8)", () => {
  it("keeps the previous attribute in history when a team fact changes", async () => {
    const { remember, storage } = await harness();
    expect((await remember("Acme", "uses", "CRM")).status).toBe(201);
    expect((await remember("Acme", "uses", "Salesforce")).status).toBe(200);
    expect(storage.sql.exec("SELECT attribute FROM project_facts WHERE project_id='project'").toArray())
      .toEqual([{ attribute: "Salesforce" }]);
    expect(storage.sql.exec("SELECT previous_attribute, new_attribute FROM project_fact_history WHERE project_id='project'").toArray())
      .toEqual([{ previous_attribute: "CRM", new_attribute: "Salesforce" }]);
  });

  it("does not create duplicates or history for case and spacing variants of the same key", async () => {
    const { remember, storage } = await harness();
    await remember("Acme", "uses", "CRM");
    await remember("  acme ", "USES", "CRM");
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM project_facts WHERE project_id='project'").toArray()).toEqual([{ n: 1 }]);
    expect(storage.sql.exec("SELECT COUNT(*) AS n FROM project_fact_history WHERE project_id='project'").toArray()).toEqual([{ n: 0 }]);
  });
});
