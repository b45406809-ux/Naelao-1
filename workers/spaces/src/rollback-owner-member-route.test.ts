import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

// D21-06: the provisioner's rollback removes the owner member of a Space that never became active.
const secret = "rollback-owner-member-secret";

async function call(status: string, method: string) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("CREATE TABLE orgs (id TEXT PRIMARY KEY, status TEXT NOT NULL); INSERT INTO orgs VALUES ('t1','active')");
  db.prepare("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1',?)").run(status);
  const fetch = vi.fn(async () => Response.json({ ok: true }));
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret, SPACE_DO: { idFromName: (n: string) => n, get: () => ({ fetch }) } } as never;
  const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/s1/members/u1", {
    method, headers: { "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
  }), env);
  return { status: response.status, forwarded: fetch.mock.calls.length };
}

describe("owner member rollback (D21-06)", () => {
  it.each(["provisioning", "error"])("forwards the delete while the Space is %s", async (status) => {
    expect(await call(status, "DELETE")).toEqual({ status: 200, forwarded: 1 });
  });
  it("still refuses reads of a Space that is not active, and deletes of a suspended one", async () => {
    expect(await call("error", "GET")).toEqual({ status: 403, forwarded: 0 });
    expect(await call("suspended", "DELETE")).toEqual({ status: 403, forwarded: 0 });
  });
});
