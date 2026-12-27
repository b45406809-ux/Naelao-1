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

  // D18.M1.2 (T0-3): a plain member sees what is addressed to them and notices about their own bots.
  it("keeps Space-wide notices from a plain member except for their own bot", async () => {
    const { space, create, storage } = setup();
    await create(null);
    await create("member-a");
    storage.sql.exec("INSERT INTO projects (id, space_id, name, created_by, created_at) VALUES ('mine','s1','Mine','member-a',datetime('now')), ('other','s1','Other','owner-b',datetime('now'))");
    for (const project_id of ["mine", "other"]) await space.fetch(new Request("http://space/notifications", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "s1", kind: "approval_requested", title: project_id, project_id }),
    }));
    const seen = await (await space.fetch(new Request("http://space/notifications?viewer_user_id=member-a&viewer_own_only=true"))).json() as { data: Array<{ title: string; recipient_user_id: string | null }> };
    expect(seen.data.map((n) => [n.title, n.recipient_user_id]).sort()).toEqual([["Review", "member-a"], ["mine", null]]);
  });

  // An approval raised with only the agent's id (the external API path) still says whose bot it is.
  it("names the bot's maker from the source agent when a notice has no project", async () => {
    const { space, storage } = setup();
    storage.sql.exec("INSERT INTO projects (id, space_id, name, created_by, created_at) VALUES ('other','s1','Other','owner-b',datetime('now'))");
    await space.fetch(new Request("http://space/notifications", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "s1", kind: "approval_requested", title: "Send", body: "private", source_agent_id: "other" }) }));
    const seen = await (await space.fetch(new Request("http://space/notifications?viewer_user_id=admin-a"))).json() as { data: Array<{ bot_name: string; bot_creator: string }> };
    expect(seen.data).toMatchObject([{ bot_name: "Other", bot_creator: "owner-b" }]);
  });
});
