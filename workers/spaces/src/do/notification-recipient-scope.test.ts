import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "notification-test" } as never);
  const create = (recipient_user_id: string | null) => space.fetch(new Request("http://space/notifications", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ space_id: "s1", kind: "approval_requested", title: "Review", recipient_user_id }),
  }));
  return { space, create, storage };
}

describe("recipient-scoped Space notifications", () => {
  it("shows private notifications only to the recipient and excludes them from automatic external escalation", async () => {
    const { space, create, storage } = setup();
    await create(null);
    const privateNotification = await create("owner-b");
    const privateId = ((await privateNotification.json()) as { id: string }).id;
    storage.sql.exec("UPDATE notifications SET created_at=datetime('now','-1 hour')");

    const caller = await (await space.fetch(new Request("http://space/notifications?viewer_user_id=caller-a"))).json() as { data: Array<{ recipient_user_id: string | null }> };
    expect(caller.data).toHaveLength(1);
    expect(caller.data).toMatchObject([{ recipient_user_id: null }]);
    const owner = await (await space.fetch(new Request("http://space/notifications?viewer_user_id=owner-b"))).json() as { data: Array<{ recipient_user_id: string | null }> };
    expect(owner.data).toHaveLength(2);
    const escalations = await (await space.fetch(new Request("http://space/notifications?undelivered_only=true&stale_after_minutes=15"))).json() as { data: Array<{ recipient_user_id: string | null }> };
    expect(escalations.data).toHaveLength(1);
    expect(escalations.data).toMatchObject([{ recipient_user_id: null }]);

    const markRead = (actor_user_id: string) => space.fetch(new Request("http://space/notifications", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "mark_read", notification_id: privateId, actor_user_id }),
    }));
    await markRead("caller-a");
    expect((storage.sql.exec("SELECT status FROM notifications WHERE id=?", privateId).toArray()[0] as { status: string }).status).toBe("unread");
    await markRead("owner-b");
    expect((storage.sql.exec("SELECT status FROM notifications WHERE id=?", privateId).toArray()[0] as { status: string }).status).toBe("read");
  });
});
