import { describe, expect, it } from "vitest";
import worker from "./index";

function setup() {
  const writes: Array<{ sql: string; values: unknown[] }> = [];
  const existing = new Set(["inc-1"]);
  const env = {
    ENVIRONMENT: "test", PLATFORM_SECRET: "p", ADMIN_SECRET: "admin-secret",
    PLATFORM_DB: {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => ({
          run: async () => { writes.push({ sql, values }); return { meta: { changes: 1 } }; },
          first: async () => existing.has(String(values[0])) ? { id: values[0] } : null,
          all: async () => ({ results: [] }),
        }),
      }),
      batch: async (statements: Array<{ run: () => Promise<unknown> }>) => Promise.all(statements.map((s) => s.run())),
    },
  };
  const send = (path: string, body: unknown, secret = "admin-secret") => worker.fetch!(new Request(`http://admin${path}`, {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-role": "platform_admin", "x-naelao-admin-secret": secret }, body: JSON.stringify(body),
  }) as never, env as never, {} as never);
  return { writes, send };
}

const incident = { title: "Sign-in is failing", severity: "major", components: ["sign_in"], message: "Looking into it." };

describe("status incidents", () => {
  it("refuses anyone without the platform admin secret", async () => {
    const { writes, send } = setup();
    expect((await send("/admin/incidents", incident, "wrong")).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("opens an incident with its first update", async () => {
    const { writes, send } = setup();
    const response = await send("/admin/incidents", incident);
    expect(response.status).toBe(201);
    expect(writes[0]?.values).toEqual(expect.arrayContaining(["Sign-in is failing", "major", "investigating", '["sign_in"]']));
    expect(writes[1]?.sql).toContain("status_incident_updates");
    expect(writes[1]?.values).toContain("Looking into it.");
  });

  it.each([{ title: "" }, { severity: "huge" }, { components: [] }, { components: ["nope"] }, { message: " " }, { state: "resolved" }])("rejects %j", async (change) => {
    const { writes, send } = setup();
    expect((await send("/admin/incidents", { ...incident, ...change })).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("resolves through an update and stamps the time", async () => {
    const { writes, send } = setup();
    expect((await send("/admin/incidents/inc-1/updates", { state: "resolved", message: "Fixed." })).status).toBe(201);
    const change = writes.find((w) => w.sql.startsWith("UPDATE status_incidents"));
    expect(change?.values).toEqual(["resolved", expect.any(String), expect.any(String), "inc-1"]);
    expect((await send("/admin/incidents/missing/updates", { state: "resolved", message: "x" })).status).toBe(404);
  });
});
