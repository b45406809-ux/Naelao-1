import { type SqlStorage, applyMigrations } from "@naelao/db";
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS, SpaceDO } from "./SpaceDO.js";

function setup() {
  const storage = createDOStorage();
  applyMigrations(
    storage as unknown as {
      sql: SqlStorage;
      transactionSync<T>(closure: () => T): T;
    },
    SPACE_DO_MIGRATIONS
  );
  const space = new SpaceDO(
    { storage } as never,
    { PLATFORM_SECRET: "project-avatar-test" } as never
  );
  storage.sql.exec(
    "INSERT INTO projects(id,space_id,name,visibility,status,created_by,owner_user_id) VALUES('bot-a','space-a','Alpha','private','active','owner-a','owner-a'),('bot-b','space-a','Beta','private','active','owner-b','owner-b')"
  );
  storage.sql.exec(
    "INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member'),('space-a','owner-b','member'),('space-a','member','member')"
  );
  storage.sql.exec(
    "INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-a','owner'),('bot-b','owner-b','owner')"
  );
  const call = (path: string, actor: string, key: unknown) =>
    space.fetch(
      new Request(`http://space${path}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actor_user_id: actor, avatar_key: key }),
      })
    );
  return { storage, space, call };
}

describe("per-Bot Origami Drop avatars", () => {
  it("persists two distinct stable selections across a SpaceDO reload and list projection", async () => {
    const { storage, call } = setup();
    expect(
      (
        await call(
          "/projects/bot-a/avatar",
          "owner-a",
          "origami-drop:drop:blue"
        )
      ).status
    ).toBe(200);
    expect(
      (
        await call(
          "/projects/bot-b/avatar",
          "owner-b",
          "origami-drop:cloud:pink"
        )
      ).status
    ).toBe(200);
    const reloaded = new SpaceDO(
      { storage } as never,
      { PLATFORM_SECRET: "project-avatar-test" } as never
    );
    const list = await reloaded.fetch(
      new Request("http://space/projects?space_id=space-a&space_manager=1")
    );
    const data = (
      (await list.json()) as {
        data: Array<{ id: string; avatar_key: string | null }>;
      }
    ).data;
    expect(
      Object.fromEntries(data.map((row) => [row.id, row.avatar_key]))
    ).toEqual({
      "bot-a": "origami-drop:drop:blue",
      "bot-b": "origami-drop:cloud:pink",
    });
    expect(
      await (
        await reloaded.fetch(
          new Request("http://space/projects/bot-a?space_manager=1")
        )
      ).json()
    ).toMatchObject({ avatar_key: "origami-drop:drop:blue" });
    expect(
      await (
        await reloaded.fetch(
          new Request("http://space/projects/bot-b?space_manager=1")
        )
      ).json()
    ).toMatchObject({ avatar_key: "origami-drop:cloud:pink" });
  });

  it("denies another member and rejects avatar keys outside the approved family", async () => {
    const { call, storage } = setup();
    expect(
      (await call("/projects/bot-a/avatar", "member", "origami-drop:drop:blue"))
        .status
    ).toBe(403);
    expect(
      (await call("/projects/bot-a/avatar", "owner-a", "whop:folded-mark:blue"))
        .status
    ).toBe(400);
    expect(
      storage.sql
        .exec("SELECT avatar_key FROM projects WHERE id='bot-a'")
        .toArray()
    ).toEqual([{ avatar_key: null }]);
  });
});
