import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { refreshOnce, type StoredTokens } from "./oauth-refresh-lock.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function db() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE processed_webhook_events (provider TEXT NOT NULL, event_id TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT '', processed_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (provider, event_id))");
  const d1 = { prepare: (sql: string) => ({ bind: (...values: never[]) => ({
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  }) }) } as unknown as D1Database;
  return { d1, sqlite };
}

describe("refreshOnce", () => {
  it("spends a refresh token once when ten callers arrive at expiry", async () => {
    const { d1, sqlite } = db();
    let stored: StoredTokens = { access_token: "old", refresh_token: "r1", expires_at: Date.now() - 1 };
    let calls = 0;
    const run = () => refreshOnce({ db: d1, key: "k", spending: "r1", readStored: async () => stored, pause: () => new Promise(resolve => setTimeout(resolve, 1)),
      refresh: async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 5));
        stored = { access_token: "new", refresh_token: "r2", expires_at: Date.now() + 3_600_000 };
        return Response.json({ access_token: "new" });
      } });
    const responses = await Promise.all(Array.from({ length: 10 }, run));
    expect(calls).toBe(1);
    expect(await Promise.all(responses.map(async response => (await response.json() as { access_token: string }).access_token))).toEqual(Array(10).fill("new"));
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM processed_webhook_events").get()).toEqual({ n: 0 });
  });

  it("releases the claim when the refresh fails, and takes over an abandoned one", async () => {
    const { d1, sqlite } = db();
    const readStored = async () => undefined;
    await expect(refreshOnce({ db: d1, key: "k", spending: "r1", readStored, refresh: async () => { throw new Error("provider down"); } })).rejects.toThrow("provider down");
    sqlite.exec("INSERT INTO processed_webhook_events (provider, event_id, processed_at) VALUES ('oauth-refresh','k', datetime('now','-5 minutes'))");
    expect((await refreshOnce({ db: d1, key: "k", spending: "r1", readStored, refresh: async () => new Response("ok") })).status).toBe(200);
  });
});
