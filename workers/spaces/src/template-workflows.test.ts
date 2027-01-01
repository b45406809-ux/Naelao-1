import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { selectTemplateWorkflows } from "./template-workflows.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function db() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, project_id TEXT, name TEXT, cron_expression TEXT,
    tz TEXT, goal TEXT, script_name TEXT, params TEXT, approved_actions_json TEXT, created_at TEXT)`);
  const add = sqlite.prepare("INSERT INTO scheduled_jobs VALUES (?,?,?,'bot-1',?,'0 9 * * 1',NULL,?,?,'{\"secret\":1}','[\"mcp.call\"]','2027-01-01')");
  add.run("mine", "partner", "t1", "Weekly", "Draft the week.", "");
  add.run("script", "partner", "t1", "Script", "x", "deploy.sh");
  add.run("theirs", "client", "t1", "Client job", "Client's private instruction.", "");
  add.run("other-org", "partner", "t2", "Other", "y", "");
  return { prepare: (sql: string) => ({ bind: (...values: never[]) => ({ all: async () => ({ results: sqlite.prepare(sql).all(...values) }) }) }) } as unknown as D1Database;
}

describe("template workflow selection", () => {
  it("returns only the name, time and instruction of the author's own workflow", async () => {
    const rows = await selectTemplateWorkflows(db(), "t1", "partner", ["mine"]);
    expect(rows?.map(row => ({ ...row }))).toEqual([{ projectId: "bot-1", name: "Weekly", cron: "0 9 * * 1", tz: null, goal: "Draft the week." }]);
  });
  it.each([["theirs"], ["other-org"], ["script"], ["missing"], ["mine", "theirs"]])("refuses %s", async (...ids) => {
    expect(await selectTemplateWorkflows(db(), "t1", "partner", ids)).toBeNull();
  });
  it("refuses bad input", async () => {
    for (const ids of [[], ["mine", "mine"], "mine", [1]]) expect(await selectTemplateWorkflows(db(), "t1", "partner", ids)).toBeNull();
  });
});
