// D21.7 / 11.G5: the Space admin's switch for status incident notices.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { NOTIFICATION_CATALOGUE } from "../../notifications/src/catalogue.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./do/SpaceDO.js";
import { readIncidentAlerts, writeIncidentAlerts } from "./space-incident-alerts.js";

const migration = readFileSync(new URL("../../../infra/migrations/0384_space_incident_subscriptions.sql", import.meta.url), "utf8");

describe("incident alert subscription", () => {
  it("is off until turned on, and belongs to one tenant's Space", async () => {
    const db = createFakeD1([migration]) as unknown as D1Database;
    expect(await readIncidentAlerts(db, "t1", "s1")).toBe(false);
    await writeIncidentAlerts(db, "t1", "s1", true);
    await writeIncidentAlerts(db, "t1", "s1", true);
    expect(await readIncidentAlerts(db, "t1", "s1")).toBe(true);
    expect(await readIncidentAlerts(db, "t2", "s1")).toBe(false);
    await writeIncidentAlerts(db, "t1", "s1", false);
    expect(await readIncidentAlerts(db, "t1", "s1")).toBe(false);
  });
});

describe("incident notices in a Space", () => {
  function setup() {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "notification-test" } as never);
    const post = () => space.fetch(new Request("http://space/notifications", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "s1", kind: "status_incident", title: "Sign-in is failing", related_id: "status-incident:u1" }) }));
    const list = async (query: string) => (await (await space.fetch(new Request(`http://space/notifications?${query}`))).json() as { data: unknown[] }).data;
    return { storage, post, list };
  }

  it("keeps one notice per update, for admins only, and never sends it on by email", async () => {
    const { storage, post, list } = setup();
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(201);
    storage.sql.exec("UPDATE notifications SET created_at=datetime('now','-1 hour')");
    expect(await list("viewer_user_id=admin-a")).toHaveLength(1);
    expect(await list("viewer_user_id=member-a&viewer_own_only=true")).toHaveLength(0);
    expect(await list("undelivered_only=true&stale_after_minutes=15")).toHaveLength(0);
    expect(NOTIFICATION_CATALOGUE.status_incident).toMatchObject({ privacyClass: "space_admins", defaultChannels: ["in_app"] });
  });
});
