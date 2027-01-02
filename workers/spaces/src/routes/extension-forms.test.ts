import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { registerExtensionFormRoutes, removePublicForms } from "./extension-forms.js";

const form = { id: "signup", title: "Join <us>", table: "leads", fields: [
  { name: "email", label: "Email", type: "email", required: true }, { name: "news", label: "News", type: "yes_no" }] };
vi.mock("../space-auth.js", () => ({ requireSpaceMembership: () => async (_c: unknown, next: () => Promise<void>) => next() }));

/** As long as a real one: a 160-character limit here once answered every publish with "space not found" on staging. */
const INSTALL = `installation:${"a".repeat(36)}:ext_support_desk_forms:space:${"b".repeat(36)}:project:${"c".repeat(36)}:bound`;

function world(options: { plan?: string } = {}) {
  const files = new Map<string, string>(), counts = new Map<string, number>(), saved: Array<{ headers: Headers; body: any }> = [];
  const state = { status: "active", forms: [form] as unknown[] };
  const env = {
    PLATFORM_SECRET: "test-secret", EXTENSION_PUBLIC_FORMS_ENABLED: "true", PUBLIC_FORMS_URL: "https://forms.example",
    PUBLIC_FORMS_TURNSTILE_SITE_KEY: "site", PUBLIC_FORMS_TURNSTILE_SECRET_KEY: "secret",
    SCRIPTS_R2: {
      get: async (key: string) => files.has(key) ? { text: async () => files.get(key)! } : null,
      put: async (key: string, value: string) => { files.set(key, value); },
      delete: async (key: string) => { files.delete(key); },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...files.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }),
    },
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => {
      if (sql.includes("website_widget_usage")) { const n = (counts.get(String(args[1])) ?? 0) + 1; counts.set(String(args[1]), n); return { count: n }; }
      return { name: "Acme", plan_tier: options.plan ?? "free" };
    } }) }) },
    SPACE_DO: { idFromName: () => "id", get: () => ({ fetch: async (request: Request) => new URL(request.url).pathname === "/extension-runtime-work"
      ? Response.json({ acquired: true, released: true })
      : Response.json({ instance: { instance_id: INSTALL, tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: state.status, scope: "PROJECT_BOUND" },
        release: { signatureValid: true, dependenciesResolved: true },
        manifest: { capabilityRequirements: ["extension.public.form"], bundle: { primitives: [{ id: "desk", kind: "gadget", forms: state.forms }] } } }) }) },
    MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      saved.push({ headers: request.headers, body: await request.json() });
      return Response.json({ jsonrpc: "2.0", id: "1", result: {} });
    } }) },
  };
  const app = new Hono(); registerExtensionFormRoutes(app as never, async () => null);
  const owner = async (path: string, method = "GET") => app.request(`/spaces/space-a/projects/project-a/extensions/${INSTALL}/forms${path}`, {
    method, headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-a") } }, env as never);
  const publish = async () => {
    const response = await owner("/desk/signup", "POST");
    return { status: response.status, key: response.status === 201 ? (await response.json() as { url: string }).url.split("/f/")[1]! : "" };
  };
  const send = (key: string, fields: Record<string, string>, headers: Record<string, string> = {}) => app.request(`/public-forms/${key}`, {
    method: "POST", body: new URLSearchParams(fields).toString(),
    headers: { origin: "https://forms.example", "cf-connecting-ip": "203.0.113.7", "content-type": "application/x-www-form-urlencoded", ...headers } }, env as never);
  return { app, env, state, files, saved, owner, publish, send };
}

const human = (ok = true, hostname = "forms.example") => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: ok, hostname })));
afterEach(() => vi.unstubAllGlobals());

describe("extension public forms", () => {
  it("publishes a declared form, draws it with escaped words and saves only its fields", async () => {
    const w = world(); human();
    const { status, key } = await w.publish();
    expect(status).toBe(201);
    const shown = await w.app.request(`/public-forms/${key}`, {}, w.env as never);
    const html = await shown.text();
    expect(shown.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain("Join &#60;us&#62;");
    expect(html).toContain(`action="/f/${key}"`);
    const sent = await w.send(key, { email: "a@b.co", news: "yes", extra: "x", "cf-turnstile-response": "t" });
    expect(sent.status).toBe(200);
    expect(w.saved[0]!.body.params).toEqual({ name: "app_desk_insert", arguments: { table: "leads", record: { email: "a@b.co", news: 1 } } });
    expect(w.saved[0]!.headers.get("x-naelao-outside-content")).toBe("public_form");
    const listed = await (await w.owner("")).json() as { forms: Array<{ url: string | null; changed: boolean }> };
    expect(listed.forms[0]).toMatchObject({ url: `https://forms.example/f/${key}`, changed: false });
  });

  it("refuses other sites, failed or borrowed human checks, and too many answers", async () => {
    const w = world(); human();
    const { key } = await w.publish();
    const fields = { email: "a@b.co", "cf-turnstile-response": "t" };
    expect((await w.send(key, fields, { origin: "https://evil.example" })).status).toBe(403);
    human(false); expect((await w.send(key, fields)).status).toBe(403);
    human(true, "other.pages.dev"); expect((await w.send(key, fields)).status).toBe(403);
    human();
    expect((await w.send(key, { "cf-turnstile-response": "t" })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await w.send(key, fields)).status).toBe(200);
    expect((await w.send(key, fields)).status).toBe(429);
    expect(w.saved).toHaveLength(5);
  });

  it("closes when the extension pauses or changes the form, and on take-down or removal", async () => {
    const w = world(); human();
    const { key } = await w.publish();
    const show = async () => (await w.app.request(`/public-forms/${key}`, {}, w.env as never)).status;
    w.state.status = "disabled"; expect(await show()).toBe(404);
    w.state.status = "active";
    w.state.forms = [{ ...form, fields: [...form.fields, { name: "phone", label: "Phone", type: "phone" }] }];
    expect(await show()).toBe(404);
    expect((await w.publish()).key).toBe(key);
    expect(await show()).toBe(200);
    expect((await w.owner("/desk/signup", "DELETE")).status).toBe(200);
    expect(await show()).toBe(404);
    await w.publish();
    await removePublicForms(w.env as never, "tenant-a", "space-a", INSTALL);
    expect([...w.files.keys()]).toEqual([]);
  });

  it("needs a signed internal request, and forgets forms of a removed extension at the limit", async () => {
    const w = world();
    const unsigned = await w.app.request(`/spaces/space-a/projects/project-a/extensions/${INSTALL}/forms/desk/signup`, { method: "POST", headers: { "x-naelao-tenant-id": "tenant-a" } }, w.env as never);
    expect(unsigned.status).toBeGreaterThanOrEqual(400);
    expect(w.files.size).toBe(0);
    w.files.set("public-forms-index/tenant-a/space-a/install-old/desk.signup", "b".repeat(32));
    const live = w.env.SPACE_DO.get();
    w.env.SPACE_DO.get = () => ({ fetch: async (request: Request) => new URL(request.url).searchParams.get("instance_id") === "install-old" ? new Response("{}", { status: 404 }) : live.fetch(request) });
    expect((await w.publish()).status).toBe(201);
    expect([...w.files.keys()].some(key => key.includes("install-old"))).toBe(false);
  });

  it("holds the plan's form count and stays off without the flag", async () => {
    const w = world();
    w.state.forms = [form, { ...form, id: "second" }];
    expect((await w.publish()).status).toBe(201);
    expect((await w.owner("/desk/second", "POST")).status).toBe(402);
    w.env.EXTENSION_PUBLIC_FORMS_ENABLED = "false";
    expect((await w.owner("/desk/signup", "POST")).status).toBe(404);
  });
});
