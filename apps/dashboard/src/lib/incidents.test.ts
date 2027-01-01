import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/naelao/[...naelaoRoute]/route";
import {
  AFFECTED_PARTS, createIncident, incidentInput, isForbidden, isTest, listIncidents, postIncidentUpdate,
  splitIncidents, type Incident,
} from "./incidents";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.unstubAllGlobals(); });

const draft = { title: "  Sign-in is failing ", message: " Looking into it. ", severity: "major" as const, components: ["sign_in"], test: true };
const incident = (id: string, state: string, title = "x"): Incident =>
  ({ id, state, title, severity: "minor", components_json: '["chat"]', started_at: "2027-01-01T00:00:00.000Z", resolved_at: null });

function capture(response: Response = Response.json({ data: [] })) {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    seen.push({ url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    return response.clone();
  }));
  return seen;
}

describe("incident form", () => {
  it("marks a test in the title and the message, once", () => {
    expect(incidentInput(draft)).toEqual({ title: "TEST: Sign-in is failing", message: "TEST: Looking into it.", severity: "major", components: ["sign_in"] });
    expect(incidentInput({ ...draft, title: "TEST: a", message: "test: b" })).toMatchObject({ title: "TEST: a", message: "TEST: b" });
    expect(incidentInput({ ...draft, test: false })).toMatchObject({ title: "Sign-in is failing", message: "Looking into it." });
  });

  it("offers exactly the parts the server accepts, by plain name", () => {
    expect(AFFECTED_PARTS.map((p) => p.id)).toEqual(["router", "shell", "sign_in", "chat", "scheduled_jobs", "platform_dependencies"]);
  });

  it("splits open from resolved, and knows a test incident", () => {
    const { open, recent } = splitIncidents([incident("a", "resolved"), incident("b", "monitoring")]);
    expect([open.map((i) => i.id), recent.map((i) => i.id)]).toEqual([["b"], ["a"]]);
    expect(isTest(incident("c", "investigating", "TEST: y"))).toBe(true);
    expect(isTest(incident("c", "investigating"))).toBe(false);
  });
});

describe("incident calls", () => {
  it("uses the existing operator routes", async () => {
    const seen = capture();
    await listIncidents();
    await createIncident(incidentInput(draft));
    await postIncidentUpdate(incident("i/1", "investigating", "TEST: y"), "resolved", "Fixed.");
    expect(seen.map((s) => [s.method, new URL(s.url).pathname])).toEqual([
      ["GET", "/v1/builder/operator/incidents"],
      ["POST", "/v1/builder/operator/incidents"],
      ["POST", "/v1/builder/operator/incidents/i%2F1/updates"],
    ]);
    expect(seen[2]!.body).toEqual({ state: "resolved", message: "TEST: Fixed." });
  });

  it("tells a refusal from any other failure", async () => {
    capture(Response.json({ error_code: "forbidden" }, { status: 403 }));
    expect(isForbidden(await listIncidents().catch((e: unknown) => e))).toBe(true);
    capture(new Response("no", { status: 500 }));
    expect(isForbidden(await listIncidents().catch((e: unknown) => e))).toBe(false);
  });

  it("passes the console proxy in cookie mode", async () => {
    const paths: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL) => { paths.push(url.pathname); return Response.json({}); }));
    for (const [handler, method, path] of [
      [GET, "GET", "v1/builder/operator/incidents"],
      [POST, "POST", "v1/builder/operator/incidents"],
      [POST, "POST", "v1/builder/operator/incidents/abc/updates"],
    ] as const) {
      const response = await handler(new Request(`https://console.test/api/naelao/${path}`, {
        method, headers: { "x-naelao-cookie-session": "1", origin: "https://console.test", cookie: "__Host-naelao-team=a.b.c" },
      }), { params: { naelaoRoute: path.split("/") } });
      expect(response.status).toBe(200);
    }
    expect(paths).toEqual(["/v1/builder/operator/incidents", "/v1/builder/operator/incidents", "/v1/builder/operator/incidents/abc/updates"]);
  });
});
