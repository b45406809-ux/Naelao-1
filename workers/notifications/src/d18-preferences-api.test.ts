// D18.M2.1 API: preferences are written and read per tenant and owner, validated, and reachable only with a
// valid internal token bound to the tenant, path and body.
import { describe, expect, it } from "vitest";
import { mintInternalTokenV2 } from "@naelao/http";
import worker, { type NotificationsEnv } from "./index.js";

type Pref = { channels_json: string; muted_until: string | null; updated_at: string };

function fakeDb() {
  const rows = new Map<string, Pref & { kind: string }>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO notification_kind_preferences")) {
                const [tenant, owner, kind, channels, muted, updated] = args as [string, string, string, string, string | null, string];
                rows.set(`${tenant}|${owner}|${kind}`, { kind, channels_json: channels, muted_until: muted, updated_at: updated });
              }
              return { success: true, meta: { changes: 1 } };
            },
            async all() {
              const [tenant, owner] = args as string[];
              const results = [...rows.entries()].filter(([k]) => k.startsWith(`${tenant}|${owner}|`)).map(([, v]) => v);
              return { results };
            },
            async first() {
              if (sql.includes("FROM orgs")) return { status: "active" };
              return null;
            },
          };
        },
      };
    },
  };
  return db as unknown as D1Database;
}

const SECRET = "synthetic-platform-secret";
const env = (db: D1Database) => ({ ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, WEBHOOK_SIGNING_SECRET: "test-secret", RESEND_API_KEY: "test-key", RESEND_API_URL: "https://resend.test", PLATFORM_DB: db }) as unknown as NotificationsEnv;

async function call(db: D1Database, method: string, path: string, tenant: string, body?: unknown) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const token = await mintInternalTokenV2(SECRET, { tenantId: tenant, userId: "", role: "", method, path, body: text });
  return worker.fetch!(new Request(`https://notifications${path}`, {
    method, headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
    ...(text ? { body: text } : {}),
  }), env(db), {} as ExecutionContext);
}

describe("D18.M2.1 preferences API", () => {
  it("writes a user override and reads it back for the same tenant only", async () => {
    const db = fakeDb();
    const put = await call(db, "PUT", "/internal/preferences/user/user-1/approval_requested", "tenant-a", { channels: ["in_app", "email"] });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ kind: "approval_requested", channels: ["in_app", "email"] });
    const own = await call(db, "GET", "/internal/preferences/user/user-1", "tenant-a");
    expect(await own.json()).toMatchObject({ preferences: [{ kind: "approval_requested", channels: ["in_app", "email"] }] });
    const other = await call(db, "GET", "/internal/preferences/user/user-1", "tenant-b");
    expect(await other.json()).toEqual({ preferences: [] });
  });

  it("stores a Space default under the space owner id, separate from user rows", async () => {
    const db = fakeDb();
    await call(db, "PUT", "/internal/preferences/space/space-1/run_failed", "tenant-a", { channels: ["email"] });
    const space = await call(db, "GET", "/internal/preferences/space/space-1", "tenant-a");
    expect(await space.json()).toMatchObject({ preferences: [{ kind: "run_failed", channels: ["email"] }] });
    const user = await call(db, "GET", "/internal/preferences/user/space-1", "tenant-a");
    expect(await user.json()).toEqual({ preferences: [] });
  });

  it("refuses an unknown kind, an invalid channel list and a bad mute time", async () => {
    const db = fakeDb();
    expect((await call(db, "PUT", "/internal/preferences/user/user-1/made_up", "tenant-a", { channels: ["in_app"] })).status).toBe(400);
    expect((await call(db, "PUT", "/internal/preferences/user/user-1/run_failed", "tenant-a", { channels: ["sms"] })).status).toBe(400);
    expect((await call(db, "PUT", "/internal/preferences/user/user-1/run_failed", "tenant-a", { channels: ["in_app"], muted_until: "soon" })).status).toBe(400);
  });

  it("refuses a request without a valid internal token", async () => {
    const db = fakeDb();
    const token = await mintInternalTokenV2("wrong-secret", { tenantId: "tenant-a", userId: "", role: "", method: "PUT", path: "/internal/preferences/user/user-1/run_failed", body: JSON.stringify({ channels: ["in_app"] }) });
    const response = await worker.fetch!(new Request("https://notifications/internal/preferences/user/user-1/run_failed", {
      method: "PUT", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ channels: ["in_app"] }),
    }), env(db), {} as ExecutionContext);
    expect(response.status).toBe(403);
  });
});
