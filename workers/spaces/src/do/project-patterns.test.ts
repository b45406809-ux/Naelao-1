import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { instantiateBlueprint, type SpaceBlueprint } from "@naelao/agent-sdk";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// Part 33.15: a Space template leaves a pattern behind, and each use of it makes one Project with its alert.
const template = (extra: Record<string, unknown> = {}): SpaceBlueprint => ({
  id: "desk", schemaVersion: "2.0", metadata: { name: "Desk" }, templateCategory: "agency", projects: [],
  requiredExtensions: [], requiredCredentials: [],
  projectPatterns: [{ id: "client", eventTriggers: [{ event: "partner.client_problem", notify: "email" }],
    project: { name: "Client", kind: "DualPane", templateMode: "cowork_studio", viewports: {}, systemPrompt: "", initialTasks: [], starterFiles: [] }, ...extra }],
});

describe("project patterns", () => {
  it("makes a Project per use, each hearing only its own client's problems", async () => {
    const storage = createDOStorage();
    const kv = new Map<string, unknown>();
    Object.assign(storage, { get: async (key: string) => kv.get(key), put: async (key: string, value: unknown) => { kv.set(key, value); } });
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "pattern-test" } as never);
    await space.instantiateBlueprint(template(), "space-a");
    const acme = await space.stampProjectTemplate("space-a", "client", { name: "Acme" });
    const bolt = await space.stampProjectTemplate("space-a", "client", { name: "Bolt" });
    expect(acme.projectId).not.toBe(bolt.projectId);
    const triggers = storage.sql.exec<{ project_id: string; event_type: string; script_name: string; params: string }>(
      "SELECT project_id, event_type, script_name, params FROM event_triggers ORDER BY rowid").toArray();
    expect(triggers).toEqual([acme, bolt].map(made => ({ project_id: made.projectId, event_type: "partner.client_problem", script_name: "notify.email", params: "{}" })));
    await expect(space.stampProjectTemplate("space-a", "nothing", {})).rejects.toThrow("unknown_project_template:nothing");
  });

  it("refuses a pattern that would run anything but telling the owner", () => {
    expect(() => instantiateBlueprint(template(), "space-a")).not.toThrow();
    for (const eventTriggers of [[{ event: "partner.client_problem", notify: "run" }], [{ event: "workspace.file_changed", notify: "email" }],
      [{ event: "partner.client_problem", notify: "email", to: "x@example.com" }]])
      expect(() => instantiateBlueprint(template({ eventTriggers }), "space-a")).toThrow("blueprint_project_patterns_invalid");
  });
});
