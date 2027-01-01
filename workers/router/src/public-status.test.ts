import { describe, expect, it } from "vitest";
import { type Env, app } from "./index";

const now = new Date().toISOString();
const day = now.slice(0, 10);

function env(rows: { daily?: unknown[]; incidents?: unknown[]; updates?: unknown[] }, fail = false) {
  const db = {
    prepare: (sql: string) => {
      const statement = {
        bind: () => statement,
        all: async () => {
          if (fail) throw new Error("D1 unavailable");
          return { results: sql.includes("FROM synthetic_daily") ? rows.daily ?? [] : sql.includes("FROM status_incident_updates") ? rows.updates ?? [] : rows.incidents ?? [] };
        },
        first: async () => null,
      };
      return statement;
    },
  };
  return { ENVIRONMENT: "test", JWT_SECRET: "test-secret", PLATFORM_SECRET: "test-secret", PLATFORM_DB: db } as unknown as Env;
}

const row = (check_name: string, last_success: number, ok = 1, total = 1, last_at = now) => ({ check_name, day, total, ok, last_success, last_at });

describe("GET /v1/status", () => {
  it("answers without sign-in with one entry per component", async () => {
    const response = await app.request("/v1/status", {}, env({
      daily: [row("router_health", 1, 3, 4), row("sign_in", 0, 0, 1), row("shell_page", 1, 1, 1, "2000-01-01T00:00:00.000Z")],
      incidents: [{ id: "inc-1", title: "Slow replies", severity: "minor", state: "identified", components_json: '["chat","router"]', started_at: now, resolved_at: null, created_by: "secret-person" }],
      updates: [{ incident_id: "inc-1", state: "identified", message: "We know why.", created_at: now }],
    }));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("secret-person");
    const body = JSON.parse(text) as { overall: string; components: Array<{ id: string; status: string; uptime_pct: number | null }>; incidents: unknown[] };
    expect(body.components.map((c) => c.id)).toEqual(["router", "shell", "sign_in", "chat", "scheduled_jobs", "platform_dependencies"]);
    expect(Object.fromEntries(body.components.map((c) => [c.id, c.status]))).toEqual({
      router: "degraded", shell: "unknown", sign_in: "down", chat: "degraded", scheduled_jobs: "unknown", platform_dependencies: "unknown",
    });
    expect(body.components[0]?.uptime_pct).toBe(75);
    expect(body.overall).toBe("down");
    expect(body.incidents).toEqual([expect.objectContaining({ id: "inc-1", components: ["chat", "router"], updates: [{ state: "identified", message: "We know why.", created_at: now }] })]);
  });

  it("says unavailable rather than all clear when the records cannot be read", async () => {
    const response = await app.request("/v1/status", {}, env({}, true));
    expect(response.status).toBe(503);
  });

  it("opens only that exact read", async () => {
    expect((await app.request("/v1/status", { method: "POST" }, env({}))).status).toBe(401);
    expect((await app.request("/v1/status/incidents", {}, env({}))).status).toBe(401);
  });
});
