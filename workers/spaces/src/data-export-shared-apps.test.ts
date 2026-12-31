// 11.G2: a Space export carries the data of the micro apps the Space shares; a personal export does not.
import { describe, expect, it } from "vitest";
import { sharedMicroApps } from "./data-export-job.js";
import { handleDataExport } from "./data-export-store.js";
import { callStore, seededStorage } from "./data-export-test-helpers.js";

const SECRET = "export-test-secret";
const manifest = { id: "ext_orders", type: "extension", declaredPermissions: ["extension.gadget.read"], capabilityRequirements: ["extension.gadget.read"], gadgets: [], daemons: [], commands: [], channels: [], containers: [],
  bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_orders", version: "1.0.0", primitives: [{ schemaVersion: "1.0", id: "journal", kind: "gadget", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, scope: "SPACE_SHARED" }] } };

function installed() {
  const storage = seededStorage();
  const release = (id: string, scope: string) => {
    storage.sql.exec("INSERT INTO installed_extensions VALUES (?, '{}', 'alex', 'now', 'now')", id);
    storage.sql.exec("INSERT INTO extension_releases (extension_id, version, manifest_json, artifact_sha256, host_signature, created_by, created_at) VALUES (?, '1.0.0', ?, ?, 'sig', 'alex', 'now')",
      id, JSON.stringify({ ...manifest, id, bundle: { ...manifest.bundle, id, version: "1.0.0", primitives: [{ schemaVersion: "1.0", id: "journal", kind: "gadget", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, scope }] } }), "a".repeat(64));
  };
  release("ext_orders", "SPACE_SHARED");
  release("ext_board", "PROJECT_BOUND");
  const install = (id: string, extension: string, scope: string, project: string | null, key: string) => storage.sql.exec(
    `INSERT INTO extension_instances (instance_id, extension_id, tenant_id, space_id, project_id, scope, instance_key, owner_key, installed_by, installed_at, release_version)
     VALUES (?, ?, 't1', 's1', ?, ?, ?, ?, 'alex', 'now', '1.0.0')`, id, extension, project, scope, key, id);
  install("i-space", "ext_orders", "SPACE_SHARED", null, "default");
  install("i-team", "ext_board", "PROJECT_BOUND", "team", "team");
  install("i-sam", "ext_board", "PROJECT_BOUND", "sam-bot", "sams");
  install("i-mine", "ext_orders", "SPACE_USER", null, "mine");
  return storage;
}

describe("shared micro-app data", () => {
  it("is named only for a Space export, only for the Space and projects in it", async () => {
    const who = { tenant_id: "t1", space_id: "s1", user_id: "alex" };
    const space = await callStore(installed(), "shared-apps", { ...who, scope: "space" });
    expect(space.status).toBe(200);
    expect(space.json.apps.map((app: { appId: string; projectId: string | null }) => [app.appId, app.projectId]))
      .toEqual([["journal", null], ["team_journal", "team"]]);
    expect((await callStore(installed(), "shared-apps", { ...who, scope: "user" })).json.apps).toEqual([]);
  });

  it("is read from each app's own object, and says which could not be read", async () => {
    const storage = installed();
    const asked: string[] = [], files: Record<string, unknown> = {};
    const omitted: Array<{ item: string; reason: string }> = [];
    const env = { PLATFORM_SECRET: SECRET, MICRO_APP_DO: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (request: Request) => {
        const { scope } = await request.json() as { scope: { appId: string } };
        asked.push(scope.appId);
        return scope.appId === "journal" ? Response.json({ present: true, snapshot: { tables: "SHARED-ROWS" } }) : new Response("no", { status: 503 });
      } }),
    } };
    const deps = { spaceStub: async () => ({ fetch: (request: Request) => handleDataExport(storage.sql as never, request, SECRET) }) };
    await sharedMicroApps(env as never, deps, { tenantId: "t1", spaceId: "s1", userId: "alex", scope: "space" }, "spaces/s1",
      async (name, value) => { files[name] = value; }, omitted);
    expect(asked).toEqual(["journal", "team_journal"]);
    expect(JSON.stringify(files["spaces/s1/shared-apps/i-space-journal.json"])).toContain("SHARED-ROWS");
    expect(omitted).toEqual([{ item: "spaces/s1/shared-apps/i-team-team_journal.json", reason: "unavailable" }]);
  });
});
