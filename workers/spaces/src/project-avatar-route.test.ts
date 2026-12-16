import { type SqlStorage, applyMigrations } from "@naelao/db";
import { mintInternalToken } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS, SpaceDO } from "./do/SpaceDO.js";
import worker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "project-avatar-route-test";

describe("PUT /spaces/:spaceId/projects/:projectId/avatar authorization", () => {
  it("allows the current Bot owner and Space admin, denies another member, and follows ownership transfer", async () => {
    const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
    db.exec(
      "INSERT INTO spaces (id,tenant_id,status) VALUES ('space-a','tenant-a','active')"
    );
    for (const [user, role] of [
      ["owner-a", "member"],
      ["owner-b", "member"],
      ["other", "member"],
      ["admin", "admin"],
    ]) {
      db.prepare(
        "INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)"
      ).run(`member-${user}`, "space-a", "tenant-a", user, role);
    }

    const storage = createDOStorage();
    applyMigrations(
      storage as unknown as {
        sql: SqlStorage;
        transactionSync<T>(closure: () => T): T;
      },
      SPACE_DO_MIGRATIONS
    );
    storage.sql.exec(
      "INSERT INTO projects(id,space_id,name,visibility,status,created_by,owner_user_id) VALUES('bot-a','space-a','Alpha','private','active','owner-a','owner-a')"
    );
    storage.sql.exec(
      "INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member'),('space-a','owner-b','member'),('space-a','other','member'),('space-a','admin','admin')"
    );
    storage.sql.exec(
      "INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-a','owner')"
    );
    const space = new SpaceDO(
      { storage } as never,
      { PLATFORM_SECRET: secret } as never
    );
    const env = {
      PLATFORM_DB: platform,
      PLATFORM_SECRET: secret,
      SPACE_DO: {
        idFromName: vi.fn(() => "space-do-id"),
        get: vi.fn(() => ({
          fetch: (request: Request) => space.fetch(request),
        })),
      },
    } as never;
    const ctx = {
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    } as never;
    const put = async (actor: string, key: string) =>
      worker.fetch(
        new Request(
          "https://spaces.test/spaces/space-a/projects/bot-a/avatar",
          {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              "x-naelao-tenant-id": "tenant-a",
              "x-naelao-user-id": actor,
              "x-naelao-role": "product_end_user",
              "x-naelao-internal-token": await mintInternalToken(
                secret,
                "tenant-a"
              ),
            },
            body: JSON.stringify({ avatar_key: key }),
          }
        ),
        env,
        ctx
      );
    const get = async (actor: string) =>
      worker.fetch(
        new Request("https://spaces.test/spaces/space-a/projects/bot-a", {
          headers: {
            "x-naelao-tenant-id": "tenant-a",
            "x-naelao-user-id": actor,
            "x-naelao-role": "product_end_user",
            "x-naelao-internal-token": await mintInternalToken(
              secret,
              "tenant-a"
            ),
          },
        }),
        env,
        ctx
      );

    expect((await put("owner-a", "origami-drop:drop:blue")).status).toBe(200);
    expect((await put("other", "origami-drop:flame:teal")).status).toBe(403);
    expect(await (await get("owner-a")).json()).toMatchObject({
      viewer_can_change_avatar: true,
    });
    expect((await get("other")).status).toBe(404);

    storage.sql.exec(
      "DELETE FROM project_members WHERE project_id='bot-a' AND user_id='owner-a'"
    );
    storage.sql.exec(
      "INSERT INTO project_members(project_id,user_id,role) VALUES('bot-a','owner-b','owner')"
    );
    storage.sql.exec("UPDATE projects SET owner_user_id='owner-b' WHERE id='bot-a'");
    expect((await put("owner-a", "origami-drop:flame:teal")).status).toBe(403);
    expect((await put("owner-b", "origami-drop:cloud:pink")).status).toBe(200);
    expect((await put("admin", "origami-drop:pebble:violet")).status).toBe(200);

    expect((await get("owner-a")).status).toBe(404);
    expect(await (await get("owner-b")).json()).toMatchObject({
      viewer_can_change_avatar: true,
    });
    expect((await get("other")).status).toBe(404);
    expect(await (await get("admin")).json()).toMatchObject({
      viewer_can_change_avatar: true,
    });
    expect(
      storage.sql
        .exec("SELECT avatar_key FROM projects WHERE id='bot-a'")
        .toArray()
    ).toEqual([{ avatar_key: "origami-drop:pebble:violet" }]);
  });
});
