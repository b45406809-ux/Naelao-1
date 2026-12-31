// 11.G5: only a platform operator may write incidents through the router.
import { describe, expect, it } from "vitest";
import { operatorIncidents } from "./operator-incidents";

const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ id: "i1" }] }) }) }) } as unknown as D1Database;
const call = (allowed: boolean) => operatorIncidents(new Request("https://api.test/v1/builder/operator/incidents"), db,
  async () => new Response("{}", { status: allowed ? 200 : 403 }));

describe("operator incidents", () => {
  it("refuses anyone the operator gate refuses", async () => {
    expect((await call(false)).status).toBe(403);
  });
  it("lists incidents for an operator", async () => {
    const res = await call(true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ id: "i1" }] });
  });
});
