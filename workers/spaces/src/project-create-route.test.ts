import { type SqlStorage, applyMigrations } from "@naelao/db";
import { isOrigamiDropKey } from "@naelao/types";
import { mintInternalToken } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS, SpaceDO } from "./do/SpaceDO.js";
import worker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

describe("ordinary Product-session Bot creation", () => {
  it("ignores caller kind/layout and creates one server-default Live Plan Bot", async () => {
    const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
    db.exec("INSERT INTO spaces(id,tenant_id,status) VALUES('space-a','tenant-a','active')");
    db.exec("INSERT INTO space_members(id,space_id,tenant_id,end_user_id,role) VALUES('member-owner','space-a','tenant-a','owner-a','member')");

    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space-a','owner-a','member')");
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "create-route-test" } as never);
    const heads: unknown[] = [];
    const env = {
      UNIFIED_WORKSPACE_ENABLED: "true",
      AGENTS_WORKER: { fetch: async (request: Request) => {
        if (new URL(request.url).pathname === "/internal/workspaces/initialize") heads.push(await request.json());
        return Response.json({ status: "created" });
      } },
      PLATFORM_DB: platform,
      PLATFORM_SECRET: "create-route-test",
      SPACE_DO: { idFromName: vi.fn(() => "space-do-id"), get: vi.fn(() => ({ fetch: (request: Request) => space.fetch(request) })) },
    } as never;
    const token = await mintInternalToken("create-route-test", "tenant-a");
    const request = () => new Request("https://spaces.test/spaces/space-a/projects", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": "tenant-a",
        "x-naelao-user-id": "owner-a",
        "x-naelao-role": "product_end_user",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify({
        name: "Booking helper",
        description: "Confirm new booking requests",
        kind: "HeadlessPipeline",
        layout: "TerminalFirst",
        created_by: "other-user",
        system_caller: true,
      }),
    });
    const execute = () => worker.fetch(request(), env, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never);
    const response = await execute();

    expect(response.status).toBe(201);
    const result = await response.json() as { id: string; name: string; created_by: string; kind: string; avatar_key: string; viewport_config: { component: string; canvasPrimary: boolean } };
    expect(result).toMatchObject({ name: "Booking helper", created_by: "owner-a", kind: "DualPane",
      viewport_config: { component: "WorkspaceViewport", canvasPrimary: true } });
    expect(result.id).toBeTruthy();
    expect(isOrigamiDropKey(result.avatar_key)).toBe(true);
    const duplicate = await (await execute()).json();
    expect(duplicate).toMatchObject({ id: result.id, avatar_key: result.avatar_key, created: false });
    // D15-10: one empty canonical head for the new project, none for the duplicate.
    expect(heads).toEqual([{ scope: { tenantId: "tenant-a", spaceId: "space-a", projectId: result.id, jurisdiction: "global" }, entries: [] }]);
    expect(storage.sql.exec("SELECT id,created_by,kind,avatar_key FROM projects WHERE space_id='space-a'").toArray()).toEqual([
      { id: result.id, created_by: "owner-a", kind: "DualPane", avatar_key: result.avatar_key },
    ]);
  });
});
