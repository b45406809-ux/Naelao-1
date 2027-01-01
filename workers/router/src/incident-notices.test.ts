// D21.7 / 11.G5: Space admins can subscribe to status incidents. One in-app notice per incident update.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { notifyIncidentSubscribers } from "./incident-notices";
import { operatorIncidents } from "./operator-incidents";

const sql = (name: string) => readFileSync(new URL(`../../../infra/migrations/${name}`, import.meta.url), "utf8");

function setup() {
  const d1 = createFakeD1([`CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT)`, sql("0378_status_page.sql"), sql("0382_space_incident_subscriptions.sql"),
    `INSERT INTO spaces VALUES('s1','t1','active'),('s2','t2','active'),('s3','t1','suspended'),('s4','t1','active');
     INSERT INTO space_incident_subscriptions(tenant_id,space_id) VALUES('t1','s1'),('t2','s2'),('t1','s3'),('wrong','s4')`]);
  const posted: Array<{ url: string; tenant: string | null; body: Record<string, unknown> }> = [];
  let failures = 0;
  const spaces = { fetch: vi.fn(async (request: Request) => {
    if (failures > 0) { failures--; throw new Error("down"); }
    posted.push({ url: request.url, tenant: request.headers.get("x-naelao-tenant-id"), body: await request.json() });
    return Response.json({ ok: true }, { status: 201 });
  }) } as unknown as Fetcher;
  const env = { PLATFORM_DB: d1 as unknown as D1Database, PLATFORM_SECRET: "secret", SPACES_WORKER: spaces };
  return { env, posted, failing: (times: number) => { failures = times; } };
}

const update = { id: "u1", title: "Sign-in is failing", state: "investigating", message: "Looking into it." };

describe("incident notices", () => {
  it("posts one notice to each subscribed active Space, in its own tenant", async () => {
    const h = setup();
    await notifyIncidentSubscribers(h.env, update);
    expect(h.posted.map((p) => [new URL(p.url).pathname, p.tenant]).sort()).toEqual([
      ["/internal/spaces/s1/notifications", "t1"], ["/internal/spaces/s2/notifications", "t2"]]);
    expect(h.posted[0]!.body).toMatchObject({ kind: "status_incident", severity: "warning", related_id: "status-incident:u1", title: "Sign-in is failing", body: "Investigating: Looking into it." });
    expect(h.posted[0]!.body).not.toHaveProperty("recipient_user_id");
  });

  it("tries a failed delivery once more and never throws", async () => {
    const h = setup();
    h.failing(1); await notifyIncidentSubscribers(h.env, update);
    expect(h.posted).toHaveLength(2);
    h.failing(99); await expect(notifyIncidentSubscribers(h.env, update)).resolves.toBeUndefined();
  });

  const operator = (env: ReturnType<typeof setup>["env"], path: string, body: unknown, notify: Parameters<typeof operatorIncidents>[3]) =>
    operatorIncidents(new Request(`https://api.test/v1/builder/operator/incidents${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      env.PLATFORM_DB, async () => new Response("{}"), notify);

  it("is told about a new incident and each update", async () => {
    const h = setup(), notify = vi.fn();
    const created = await operator(h.env, "", { title: "Sign-in is failing", severity: "major", components: ["sign_in"], message: "Looking into it." }, notify);
    const { id } = await created.json<{ id: string }>();
    await operator(h.env, `/${id}/updates`, { state: "resolved", message: "Fixed." }, notify);
    expect(notify.mock.calls.map(([u]) => [u.title, u.state, u.message])).toEqual([
      ["Sign-in is failing", "investigating", "Looking into it."], ["Sign-in is failing", "resolved", "Fixed."]]);
    expect(new Set(notify.mock.calls.map(([u]) => u.id)).size).toBe(2);
  });

  it("does not fail the operator's write when telling fails", async () => {
    const h = setup();
    const response = await operator(h.env, "", { title: "x", severity: "minor", components: ["chat"], message: "y" }, () => { throw new Error("boom"); });
    expect(response.status).toBe(201);
  });
});
