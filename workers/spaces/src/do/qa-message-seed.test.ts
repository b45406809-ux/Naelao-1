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
    storage.sql.exec("INSERT INTO sessions(id,space_id,tenant_id,end_user_id) VALUES(?,?,?,?)", "session-qa", "space-qa", tenantId, "owner-qa");
    storage.sql.exec(`INSERT INTO threads(id,space_id,status,thread_kind,thread_tier,created_by,session_id)
      VALUES(?,?,'active','primary','tier_4_scratchpad',?,?)`, "thread-qa", "space-qa", "owner-qa", "session-qa");
    const body = JSON.stringify({ tenant_id: tenantId, space_id: "space-qa", session_id: "session-qa", owner_user_id: "owner-qa", seed_batch_id: "history-1",
      messages: [{ row_id: "m1", role: "user", content: "question", created_at: "2025-01-01T00:00:00.000Z" },
        { row_id: "m2", role: "assistant", content: "answer", created_at: "2025-01-01T00:00:01.000Z" }] });
    const seed = () => space.fetch(new Request("https://space/internal/qa/seed/messages", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body }));
    expect((await seed()).status).toBe(200);
    expect((await seed()).status).toBe(200);
    expect(storage.sql.exec<{ content: string; created_at: string; seed_batch_id: string }>(
      "SELECT content,created_at,seed_batch_id FROM messages ORDER BY created_at").toArray()).toEqual([
      { content: "question", created_at: "2025-01-01T00:00:00.000Z", seed_batch_id: "history-1" },
      { content: "answer", created_at: "2025-01-01T00:00:01.000Z", seed_batch_id: "history-1" },
    ]);
    const unseed = await space.fetch(new Request("https://space/internal/qa/unseed/messages", { method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ tenant_id: tenantId, space_id: "space-qa", session_id: "session-qa", owner_user_id: "owner-qa", seed_batch_id: "history-1" }) }));
    expect(await unseed.json()).toMatchObject({ deleted: 2 });
    expect(storage.sql.exec("SELECT id FROM messages").toArray()).toHaveLength(0);
  });
});
