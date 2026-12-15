import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { SpaceDO } from "./SpaceDO";

const SECRET = "qa-message-seed-test";

describe("QA message seed route", () => {
  it("requires internal authentication, writes idempotently through message storage, and removes only its batch", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: SECRET } as never);
    const tenantId = "tenant-qa";
    const auth = { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(SECRET, tenantId) };
    const first = await space.fetch(new Request("https://space/internal/qa/seed/messages", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(first.status).toBe(403);
    await space.fetch(new Request("https://space/internal/qa/seed/messages", { method: "POST", headers: auth, body: "{}" }));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by,last_activity_at) VALUES(?,?,?,?,?)",
      "project-qa", "space-qa", "Owner bot", "owner-qa", "2025-01-01T00:00:00.000Z");
    storage.sql.exec("INSERT INTO sessions(id,space_id,tenant_id,end_user_id,updated_at) VALUES(?,?,?,?,?)",
      "session-qa", "space-qa", tenantId, "owner-qa", "2025-01-01T00:00:00.000Z");
    storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,status,thread_kind,thread_tier,created_by,session_id)
      VALUES(?,?,?,'active','primary','tier_4_scratchpad',?,?)`, "thread-qa", "space-qa", "project-qa", "owner-qa", "session-qa");
    const initialSession = storage.sql.exec<{ updated_at: string }>("SELECT updated_at FROM sessions WHERE id='session-qa'").toArray()[0]?.updated_at;
    const initialProject = storage.sql.exec<{ last_activity_at: string }>("SELECT last_activity_at FROM projects WHERE id='project-qa'").toArray()[0]?.last_activity_at;
    const body = JSON.stringify({ tenant_id: tenantId, space_id: "space-qa", session_id: "session-qa", owner_user_id: "owner-qa", seed_batch_id: "history-1",
      messages: [{ row_id: "m1", role: "user", content: "Synthetic W0 fixture; inert test row.", created_at: "2025-01-01T00:00:00.000Z" }] });
    const seed = () => space.fetch(new Request("https://space/internal/qa/seed/messages", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body }));
    const seedResponse = await seed();
    expect(seedResponse.status).toBe(200);
    expect(await seedResponse.json()).toMatchObject({ seed_batch_id: "history-1", inserted_or_reconciled: 1,
      messages: [{ session_id: "session-qa", role: "user", author_type: "user", author_id: "owner-qa" }] });
    const replay = await seed();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ seed_batch_id: "history-1", inserted_or_reconciled: 1, messages: [{ deduplicated: true }] });
    expect(storage.sql.exec<{ content: string; created_at: string; seed_batch_id: string }>(
      "SELECT content,created_at,seed_batch_id FROM messages ORDER BY created_at").toArray()).toEqual([
      { content: "Synthetic W0 fixture; inert test row.", created_at: "2025-01-01T00:00:00.000Z", seed_batch_id: "history-1" },
    ]);
    expect(storage.sql.exec<{ updated_at: string }>("SELECT updated_at FROM sessions WHERE id='session-qa'").toArray()[0]?.updated_at).toBe(initialSession);
    expect(storage.sql.exec<{ last_activity_at: string }>("SELECT last_activity_at FROM projects WHERE id='project-qa'").toArray()[0]?.last_activity_at).toBe(initialProject);
    const unseed = await space.fetch(new Request("https://space/internal/qa/unseed/messages", { method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ tenant_id: tenantId, space_id: "space-qa", session_id: "session-qa", owner_user_id: "owner-qa", seed_batch_id: "history-1" }) }));
    expect(await unseed.json()).toMatchObject({ seed_batch_id: "history-1", deleted: 1 });
    expect(storage.sql.exec("SELECT id FROM messages").toArray()).toHaveLength(0);
    expect(storage.sql.exec<{ updated_at: string }>("SELECT updated_at FROM sessions WHERE id='session-qa'").toArray()[0]?.updated_at).toBe(initialSession);
    expect(storage.sql.exec<{ last_activity_at: string }>("SELECT last_activity_at FROM projects WHERE id='project-qa'").toArray()[0]?.last_activity_at).toBe(initialProject);
    const emptyReplay = await space.fetch(new Request("https://space/internal/qa/unseed/messages", { method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ tenant_id: tenantId, space_id: "space-qa", session_id: "session-qa", owner_user_id: "owner-qa", seed_batch_id: "history-1" }) }));
    expect(await emptyReplay.json()).toMatchObject({ seed_batch_id: "history-1", deleted: 0 });
  });
});
