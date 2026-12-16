import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import type { Env } from "../index.js";
import { csvCell, registerPublicSubmissionRoutes, submissionsToCsv } from "./public-page-submissions.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "../sqlite-d1-test-helpers.js";

// D15-03 / D15.7 item 5: the Space route that lists a public page's submissions is owner/admin only,
// and exports the append-only inbox as CSV.
const secret = "public-submissions-secret";

const fixture = {
  submissions: [
    { submissionId: "s1", action: "submit", payload: { name: "Ana", note: "hello, world" }, createdAt: "2026-12-01T00:00:00.000Z" },
    { submissionId: "s2", action: "submit", payload: { name: "=HYPERLINK(\"x\")", email: "b@example.invalid" }, createdAt: "2026-12-02T00:00:00.000Z" },
  ],
};

function harness(members: Array<[string, string]>) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const seen: string[] = [];
  const stub = { fetch: vi.fn(async (request: Request) => { seen.push(new URL(request.url).pathname + new URL(request.url).search); return Response.json(fixture); }) };
  const app = new Hono<{ Bindings: Env }>();
  registerPublicSubmissionRoutes(app);
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret, MICRO_APP_DO: { idFromName: (name: string) => name, get: () => stub } } as unknown as Env;
  const call = async (actor: string | null, role = "product_end_user", query = "?slug=contact&format=csv") => app.request(
    `/spaces/s1/apps/app-1/public-submissions${query}`,
    { headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor ?? "", "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(secret, "t1") } },
    env,
  );
  return { call, seen };
}

describe("csvCell", () => {
  it("quotes cells with commas, quotes and newlines, doubling embedded quotes", () => {
    expect(csvCell("hello, world")).toBe("\"hello, world\"");
    expect(csvCell("say \"hi\"")).toBe("\"say \"\"hi\"\"\"");
    expect(csvCell("line\nbreak")).toBe("\"line\nbreak\"");
    expect(csvCell("plain")).toBe("plain");
  });

  it("neutralises spreadsheet formula injection by prefixing a quote", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@sum")).toBe("'@sum");
  });

  it("writes null as an empty cell and objects as JSON", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell({ a: 1 })).toBe("\"{\"\"a\"\":1}\"");
  });
});

describe("submissionsToCsv", () => {
  it("has the fixed columns, then the sorted union of payload keys, one row per submission", () => {
    const csv = submissionsToCsv(fixture.submissions);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("submission_id,action,created_at,email,name,note");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe("s1,submit,2026-12-01T00:00:00.000Z,,Ana,\"hello, world\"");
  });
});

describe("GET /spaces/:spaceId/apps/:appId/public-submissions", () => {
  it("refuses a plain member", async () => {
    const h = harness([["owner-1", "owner"], ["bob", "member"]]);
    expect((await h.call("bob")).status).toBe(403);
    expect(h.seen).toEqual([]);
  });

  it("refuses a viewer", async () => {
    const h = harness([["owner-1", "owner"], ["view-1", "viewer"]]);
    expect((await h.call("view-1")).status).toBe(403);
  });

  it("lets an admin download the inbox as CSV, scoped to the requested slug", async () => {
    const h = harness([["owner-1", "owner"], ["admin-1", "admin"]]);
    const response = await h.call("admin-1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect((await response.text()).split("\r\n")[0]).toBe("submission_id,action,created_at,email,name,note");
    expect(h.seen).toEqual(["/page/submissions?slug=contact"]);
  });

  it("returns JSON when format is not csv", async () => {
    const h = harness([["owner-1", "owner"]]);
    const response = await h.call("owner-1", "product_end_user", "?slug=contact");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fixture);
  });

  it("refuses a request without an internal token", async () => {
    const app = new Hono<{ Bindings: Env }>();
    registerPublicSubmissionRoutes(app);
    const response = await app.request("/spaces/s1/apps/app-1/public-submissions?slug=contact", { headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": "owner-1", "x-naelao-role": "product_end_user" } }, { PLATFORM_DB: sqliteD1(PLATFORM_SCHEMA).platform, PLATFORM_SECRET: secret, MICRO_APP_DO: { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json(fixture) }) } } as unknown as Env);
    expect(response.status).not.toBe(200);
  });
});
