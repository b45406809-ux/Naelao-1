import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { COURSE_BUSINESS_EXTENSIONS, checkProjectInstallArtifacts, checkProjectInstallRules, describeExtensionAccess, extensionMemberPageTables, extensionMemberPagesProblem, validateProjectInstallManifest } from "@naelao/agent-sdk";
import { registerExtensionSharingRoutes } from "./extension-sharing.js";
import { eraseSpaceSites, registerExtensionSiteRoutes, removeMemberSite } from "./extension-sites.js";

vi.mock("../space-auth.js", () => ({ requireSpaceMembership: () => async (_c: unknown, next: () => Promise<void>) => next() }));

type Row = Record<string, unknown>;
function world(options: { checkout?: string; plan?: string } = {}) {
  const files = new Map<string, string>(), counts = new Map<string, number>(), mail: any[] = [], receipts = new Map<string, string>();
  let writes = 0;
  const audit: unknown[][] = [];
  const tables: Record<string, Row[]> = {
    products: [{ id: "c1", name: "Bread <basics>", description: "Bake.", price_cents: 4900, billing: "once" }, { id: "c2", name: "Club", description: "", price_cents: 900, billing: "monthly" }],
    lessons: [{ id: 2, product_id: "c1", section: "Week 1", position: 2, title: "Proofing", body: "Wait.", video_url: "javascript:alert(1)" },
      { id: 1, product_id: "c1", section: "Week 1", position: 1, title: "Flour <b>", body: "<script>x</script>", video_url: "https://video.example/1" },
      { id: 3, product_id: "c2", section: "", position: 3, title: "Club only", body: "", video_url: "" }],
    chat: [], progress: [], members: [],
  };
  const state = { status: "active", added: ["ext_store", "ext_courses", "ext_members_chat"] };
  const ids: Record<string, string> = { "install-a": "ext_store", "install-b": "ext_courses", "install-c": "ext_members_chat" };
  const env: any = {
    PLATFORM_SECRET: "test-secret", ENVIRONMENT: "staging", EXTENSION_SITES_ENABLED: "true", PUBLIC_SITES_URL: "https://sites.example",
    SITE_CHECKOUT: options.checkout ?? "test", PRODUCT_SHELL_URL: "https://shell.example",
    SCRIPTS_R2: {
      get: async (key: string) => files.has(key) ? { text: async () => files.get(key)! } : null,
      put: async (key: string, value: string) => { writes++; files.set(key, value); },
      delete: async (key: string) => { files.delete(key); },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...files.keys()].filter(key => key.startsWith(prefix)).sort().map(key => ({ key })), truncated: false }),
    },
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ run: async () => {
      if (sql.includes("processed_webhook_events")) {
        const key = `${String(args[0])}:${String(args[1])}`;
        if (sql.startsWith("INSERT")) {
          if (receipts.has(key)) return { meta: { changes: 0 } };
          receipts.set(key, String(args[2])); return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE")) return { meta: { changes: receipts.delete(key) ? 1 : 0 } };
      }
      audit.push(args); return { meta: { changes: 1 } };
    }, all: async () => ({ results: [] }), first: async () => {
      if (sql.includes("processed_webhook_events")) return { event_type: receipts.get(`${String(args[0])}:${String(args[1])}`) };
      if (sql.includes("website_widget_usage")) { const n = (counts.get(String(args[1])) ?? 0) + 1; counts.set(String(args[1]), n); return { count: n }; }
      return { name: "Acme", plan_tier: options.plan ?? "free" };
    } }) }) },
    NOTIFICATIONS_WORKER: { fetch: async (request: Request) => { mail.push(await request.json()); return Response.json({ delivered: true }); } },
    SPACE_DO: { idFromName: () => "id", get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/extension-runtime-work") return Response.json({ acquired: true, released: true });
      if (url.pathname === "/extension-installations") return Response.json({ installations: Object.entries(ids).filter(([, id]) => state.added.includes(id))
        .map(([instance_id]) => ({ instance_id, project_id: "project-a", status: "active", scope: "PROJECT_BOUND" })) });
      const instanceId = url.searchParams.get("instance_id")!;
      const built = COURSE_BUSINESS_EXTENSIONS.find(item => item.manifest.id === ids[instanceId])!;
      return Response.json({ instance: { instance_id: instanceId, tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: state.status, scope: "PROJECT_BOUND" },
        release: { signatureValid: true, dependenciesResolved: true }, manifest: JSON.parse(JSON.stringify(built.manifest)) });
    } }) },
    MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const { params } = await request.json() as any, { table, filter, limit, record, id, newest_first } = params.arguments;
      const operation = params.name.split("_").at(-1);
      const rows = tables[table]!;
      let data: unknown = { ok: true };
      if (operation === "list") { const found = rows.filter(row => Object.entries(filter ?? {}).every(([k, v]) => row[k] === v)); data = (newest_first ? [...found].reverse() : found).slice(0, limit); }
      if (operation === "insert") rows.push({ id: rows.length + 100, ...record, ...(request.headers.get("x-naelao-outside-content") ? { outside_content: request.headers.get("x-naelao-outside-content") } : {}) });
      if (operation === "delete") tables[table] = rows.filter(row => row.id !== id);
      return Response.json({ jsonrpc: "2.0", id: "1", result: { structuredContent: data } });
    } }) },
  };
  const app = new Hono(); registerExtensionSiteRoutes(app as never, async () => null);
  registerExtensionSharingRoutes(app as never, async () => null);
  const owner = async (path = "", method = "GET", body?: unknown) => app.request(`/spaces/space-a/projects/project-a/extensions/install-a/site${path}`, {
    method, ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-a") } }, env);
  const publish = async () => {
    const shown = await (await owner()).json() as any;
    const response = await owner("", "POST", { title: "Bread school", intro: "Learn.", products: shown.products });
    return { status: response.status, key: response.status === 201 ? (await response.json() as { url: string }).url.split("/s/")[1]! : "" };
  };
  const visit = (key: string, path = "", cookie = "") => app.request(`/public-sites/${key}${path}`, { headers: cookie ? { cookie } : {} }, env);
  const send = (key: string, path: string, fields: Record<string, string>, cookie = "", origin = "https://sites.example") => app.request(`/public-sites/${key}${path}`, {
    method: "POST", body: new URLSearchParams(fields).toString(),
    headers: { origin, "cf-connecting-ip": "203.0.113.7", "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) } }, env);
  /** Pays with the test button, follows the emailed link and returns the member's cookie. */
  const join = async (key: string, email: string, product = "c1") => {
    await send(key, `/test-pay/${product}`, { email });
    const token = decodeURIComponent(mail.at(-1).body.match(/enter\?t=(\S+)/)![1]);
    const entered = await send(key, "/enter", { t: token });
    return { cookie: entered.headers.get("set-cookie")!.split(";")[0]!, token, header: entered.headers.get("set-cookie")! };
  };
  return { app, env, audit, state, files, tables, mail, owner, publish, visit, send, join, get writeCount() { return writes; } };
}
afterEach(() => vi.unstubAllGlobals());

describe("members' sites", () => {
  it("ships three add-ons that pass the host's own install rules and say what they share", () => {
    const access = COURSE_BUSINESS_EXTENSIONS.map(built => {
      const manifest = validateProjectInstallManifest(JSON.parse(JSON.stringify(built.manifest)));
      checkProjectInstallRules(manifest);
      expect(checkProjectInstallArtifacts(manifest, { ...built.artifacts })).toBeFalsy();
      return describeExtensionAccess(manifest).filter(line => ["member_site", "member_pages", "shared_reads"].includes(line.kind));
    });
    expect(access).toEqual([[{ kind: "member_site", values: ["My store"] }],
      [{ kind: "member_pages", values: ["lessons"] }, { kind: "shared_reads", values: ["ext_store: products"] }],
      [{ kind: "member_pages", values: ["chat"] }, { kind: "shared_reads", values: ["ext_store: products"] }]]);
  });

  it("shows only the pages whose add-on is in the Project", async () => {
    const w = world();
    w.state.added = ["ext_store"];
    const { key } = await w.publish();
    const { cookie } = await w.join(key, "ann@example.com");
    const alone = await (await w.visit(key, "/learn", cookie)).text();
    expect(alone).toContain("Bread &#60;basics&#62;");
    expect(alone).not.toContain("lessons done");
    expect(alone).not.toContain("chat");
    expect((await w.visit(key, "/lesson/1", cookie)).status).toBe(404);
    expect((await w.visit(key, "/chat/c1", cookie)).status).toBe(404);
    w.state.added.push("ext_members_chat");
    expect(await (await w.visit(key, "/learn", cookie)).text()).toContain("/chat/c1");
    expect((await w.visit(key, "/chat/c1", cookie)).status).toBe(200);
  });

  it("lets the owner switch one add-on's sharing off and on, removing neither", async () => {
    const w = world();
    const { key } = await w.publish();
    const { cookie } = await w.join(key, "ann@example.com");
    const sharing = async (installation: string, method = "GET", body?: unknown) => w.app.request(`/spaces/space-a/projects/project-a/extensions/${installation}/sharing`, {
      method, ...(body ? { body: JSON.stringify(body) } : {}),
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(w.env.PLATFORM_SECRET, "tenant-a") } }, w.env);
    expect(await (await sharing("install-b")).json()).toEqual({ sources: [{ source: "ext_store", on: true }] });
    expect(await (await sharing("install-a")).json()).toEqual({ sources: [] });
    expect((await sharing("install-b", "PUT", { source: "ext_members_chat", on: false })).status).toBe(404);
    expect((await sharing("install-b", "PUT", { source: "ext_store", on: false })).status).toBe(200);
    const off = await (await w.visit(key, "/learn", cookie)).text();
    expect(off).not.toContain("lessons done");
    expect(off).toContain("/chat/c1");
    expect((await w.visit(key, "/lesson/1", cookie)).status).toBe(404);
    expect(await (await sharing("install-b")).json()).toEqual({ sources: [{ source: "ext_store", on: false }] });
    expect(JSON.stringify(w.audit)).toContain("sharing_off");
    await sharing("install-b", "PUT", { source: "ext_store", on: true });
    expect((await w.visit(key, "/lesson/1", cookie)).status).toBe(200);
  });

  it("publishes only the prices the owner was shown, within the plan", async () => {
    const w = world();
    expect((await w.owner("", "POST", { title: "x", products: [] })).status).toBe(409);
    const { status, key } = await w.publish();
    expect(status).toBe(201);
    w.tables.products![0]!.price_cents = 100;
    const page = await (await w.visit(key, "/buy/c1")).text();
    expect(page).toContain("$49.00");
    expect(page).toContain("Bread &#60;basics&#62;");
    expect((await (await w.owner()).json() as any).changed).toBe(true);
    w.tables.products![0]!.price_cents = 5;
    expect((await w.owner("", "POST", { title: "x", products: [] })).status).toBe(400);
  });

  it("lets only a buyer in, to what they bought, with their own progress and chat", async () => {
    const w = world();
    const { key } = await w.publish();
    expect((await w.visit(key, "/learn")).headers.get("location")).toBe(`/s/${key}/signin`);
    const { cookie, header } = await w.join(key, "Ann@Example.com");
    expect(header).toContain(`Path=/s/${key}; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`);
    expect(w.mail[0]).toMatchObject({ to: "ann@example.com", channel: "email", space_id: "space-a" });
    const learn = await (await w.visit(key, "/learn", cookie)).text();
    expect(learn.indexOf("Flour &#60;b&#62;")).toBeLessThan(learn.indexOf("Proofing"));
    expect(learn).not.toContain("Club only");
    expect((await w.visit(key, "/lesson/3", cookie)).status).toBe(404);
    expect((await w.visit(key, "/chat/c2", cookie)).status).toBe(404);
    const lesson = await (await w.visit(key, "/lesson/1", cookie)).text();
    expect(lesson).toContain("&#60;script&#62;");
    expect(lesson).toContain("https://video.example/1");
    expect(await (await w.visit(key, "/lesson/2", cookie)).text()).not.toContain("javascript:");
    await w.send(key, "/lesson/1", { done: "yes" }, cookie);
    expect(await (await w.visit(key, "/learn", cookie)).text()).toContain("1 of 2 lessons done");
    await w.send(key, "/chat/c1", { name: "Ann · Team", body: "Hi <i>" }, cookie);
    expect(w.tables.chat![0]).toMatchObject({ product_id: "c1", author: "Ann   Team", outside_content: "site_member" });
    expect((await w.send(key, "/chat/c1", { name: "team", body: "x" }, cookie)).status).toBe(400);
    expect(await (await w.visit(key, "/chat/c1", cookie)).text()).toContain("Hi &#60;i&#62;");
    expect(w.tables.members![0]).toMatchObject({ email: "ann@example.com", product_id: "c1", status: "active" });
    // A cookie or link for this site opens no other, and an emailed link is not a session.
    expect((await w.visit(key, "/learn", "naelao_member=junk.junk")).status).toBe(303);
    const link = decodeURIComponent(w.mail[0].body.match(/enter\?t=(\S+)/)![1]);
    expect((await w.visit(key, "/learn", `naelao_member=${link}`)).status).toBe(303);
  });

  it("ends access at once when the owner removes it, and a stranger gets the same answer as a buyer", async () => {
    const w = world();
    const { key } = await w.publish();
    const { cookie } = await w.join(key, "ann@example.com");
    const member = (await (await w.owner()).json() as any).members[0];
    await w.owner("/members/remove", "POST", { member: member.id, product_id: "c1" });
    expect((await w.visit(key, "/learn", cookie)).status).toBe(403);
    // Publishing and removing access are on record, without the buyer's address.
    expect(JSON.stringify(w.audit)).toContain("member_access_removed");
    expect(JSON.stringify(w.audit)).not.toContain("ann@example.com");
    const sent = w.mail.length;
    const known = await (await w.send(key, "/signin", { email: "ann@example.com" })).text();
    expect(await (await w.send(key, "/signin", { email: "who@example.com" })).text()).toBe(known);
    expect(w.mail.length).toBe(sent);
  });

  it("refuses posts from elsewhere, limits emails, and has no test payment in production", async () => {
    const w = world();
    const { key } = await w.publish();
    expect((await w.send(key, "/test-pay/c1", { email: "a@b.co" }, "", "https://evil.example")).status).toBe(403);
    await w.join(key, "a@b.co");
    for (let i = 0; i < 8; i++) await w.send(key, "/signin", { email: "a@b.co" });
    expect(w.mail.length).toBe(5);
    // Anywhere that does not say it is staging or development, production or a missing name, takes no test payment.
    for (const name of ["production", "prod", "", undefined]) {
      w.env.ENVIRONMENT = name;
      expect((await w.send(key, "/test-pay/c1", { email: "z@b.co" })).status).toBe(404);
      expect(await (await w.visit(key, "/buy/c1")).text()).toContain("Payments are not set up yet");
    }
  });

  it("says it is a test on every page before payment, and test purchases stop counting when test checkout is off", async () => {
    const w = world();
    const { key } = await w.publish();
    for (const path of ["", "/buy/c1"]) expect(await (await w.visit(key, path)).text()).toContain("Test shop.");
    expect(await (await w.send(key, "/buy/c1", { email: "ann@example.com" })).text()).toContain("Test shop.");
    expect((await (await w.owner("/preview?product=c1")).json() as any).html).toContain("Test shop.");
    const { cookie } = await w.join(key, "ann@example.com");
    expect(w.mail[0].subject).toMatch(/^\[Test\] /);
    w.env.SITE_CHECKOUT = "whop";
    expect((await w.visit(key, "/learn", cookie)).status).toBe(403);
    expect(await (await w.visit(key)).text()).not.toContain("Test shop.");
  });

  it("keeps one business's members, pages and lists away from another's", async () => {
    const w = world();
    const { key } = await w.publish();
    const { cookie, token } = await w.join(key, "ann@example.com");
    // A second business's published site, and Ann's own cookie and link taken there.
    const other = "f".repeat(32);
    const mine = JSON.parse(w.files.get(`public-sites/${key}.json`)!);
    w.files.set(`public-sites/${other}.json`, JSON.stringify({ ...mine, key: other, tenantId: "tenant-b", spaceId: "space-b" }));
    expect((await w.visit(other, "/learn", cookie)).status).not.toBe(200);
    expect((await w.send(other, "/enter", { t: token })).headers.get("set-cookie")).toBeNull();
    const asOther = await w.app.request("/spaces/space-a/projects/project-a/extensions/install-a/site", {
      headers: { "x-naelao-tenant-id": "tenant-b", "x-naelao-internal-token": await mintInternalToken(w.env.PLATFORM_SECRET, "tenant-b") } }, w.env);
    expect(asOther.status).not.toBe(200);
    expect(await asOther.text()).not.toContain("ann@example.com");
  });

  it("follows signed Whop events: paid opens, ended and refunded close, old or unsigned ones change nothing", async () => {
    const w = world({ checkout: "whop" });
    Object.assign(w.env, { WHOP_SITES_API_KEY: "k", WHOP_SITES_WEBHOOK_SECRET: "ws_test" });
    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/accounts")) return Response.json({ id: "biz_1" });
      if (url.endsWith("/account_links")) return Response.json({ url: "https://sandbox.whop.com/onboard" });
      return Response.json({ purchase_url: "/checkout/abc" });
    }));
    const { key } = await w.publish();
    expect(await (await w.visit(key, "/buy/c1")).text()).toContain("Payments are not set up yet");
    expect(await (await w.owner("/payments", "POST")).json()).toEqual({ url: "https://sandbox.whop.com/onboard" });
    const started = await w.send(key, "/buy/c2", { email: "ann@example.com" });
    expect(started.headers.get("location")).toBe("https://sandbox.whop.com/checkout/abc");
    const checkout = calls.at(-1)!.body;
    expect(checkout.plan).toMatchObject({ company_id: "biz_1", plan_type: "renewal", renewal_price: 9, billing_period: 30 });

    const event = async (type: string, data: unknown, at: string, secret = "ws_test", id = `evt_${type}_${at.replace(/[^A-Za-z0-9_-]/g, "_")}`) => {
      const raw = JSON.stringify({ type, timestamp: at, data }), time = String(Math.floor(Date.now() / 1000));
      const macKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", macKey, new TextEncoder().encode(`${id}.${time}.${raw}`)))));
      return w.app.request("/public-sites-webhook/whop", { method: "POST", body: raw,
        headers: { "webhook-id": id, "webhook-timestamp": time, "webhook-signature": `v1,${mac}` } }, w.env);
    };
    const paid = { id: "mem_1", metadata: checkout.metadata };
    const status = async (productId = "c2") => ((await (await w.owner()).json() as any).members as any[]).find(member => member.product_id === productId)?.status;
    const beforeForeignBuyer = { writes: w.writeCount, mails: w.mail.length, audit: w.audit.length };
    const foreignBuyer = await event("membership.activated", { id: "foreign", metadata: { ...checkout.metadata, naelao_buyer: "b".repeat(64) } }, "2027-01-01T00:00:00Z");
    await expect(foreignBuyer.json()).resolves.toEqual({ applied: false });
    expect({ writes: w.writeCount, mails: w.mail.length, audit: w.audit.length }).toEqual(beforeForeignBuyer);
    expect((await event("membership.activated", paid, "2027-01-02T00:00:00Z", "ws_wrong")).status).toBe(401);
    expect((await event("refund.created", { payment: { membership_id: "mem_1" } }, "2027-01-02T00:00:00Z")).status).toBe(503);
    expect(await status()).toBeUndefined();
    const paymentEventId = "payment-event-1";
    const firstPaid = await event("membership.activated", paid, "2027-01-02T00:00:00Z", "ws_test", paymentEventId);
    expect(await status()).toBe("active");
    expect(w.mail.at(-1).to).toBe("ann@example.com");
    const afterPaid = { writes: w.writeCount, mails: w.mail.length, audit: w.audit.length };
    await expect(firstPaid.json()).resolves.toEqual({ applied: true });
    const duplicate = await event("membership.activated", paid, "2027-01-02T00:00:00Z", "ws_test", paymentEventId);
    await expect(duplicate.json()).resolves.toEqual({ applied: false, duplicate: true });
    expect({ writes: w.writeCount, mails: w.mail.length, audit: w.audit.length }).toEqual(afterPaid);
    const collision = await event("refund.created", { payment: { membership_id: "mem_1" } }, "2027-01-03T00:00:00Z", "ws_test", paymentEventId);
    expect(collision.status).toBe(409);
    expect({ writes: w.writeCount, mails: w.mail.length, audit: w.audit.length }).toEqual(afterPaid);
    const token = decodeURIComponent(w.mail.at(-1).body.match(/enter\?t=(\S+)/)![1]);
    const cookie = (await w.send(key, "/enter", { t: token })).headers.get("set-cookie")!.split(";")[0]!;
    expect((await w.visit(key, "/lesson/3", cookie)).status).toBe(200);
    // A renewal that was not paid ends the membership at Whop, and with it the pages here.
    await event("membership.deactivated", { id: "mem_1", metadata: checkout.metadata }, "2027-02-02T00:00:00Z");
    expect(await status()).toBe("ended");
    for (const path of ["/learn", "/lesson/3", "/chat/c2"]) expect((await w.visit(key, path, cookie)).status).not.toBe(200);
    await event("membership.activated", paid, "2027-01-02T00:00:00Z");
    expect(await status()).toBe("ended");
    await event("membership.activated", paid, "2027-02-03T00:00:00Z");
    await event("refund.created", { payment: { membership_id: "mem_1" } }, "2027-02-04T00:00:00Z");
    await event("membership.activated", paid, "2027-03-01T00:00:00Z");
    expect(await status()).toBe("refunded");

    // An unknown order releases its receipt for retry; the same signed provider event can reconcile once its order exists.
    const secondPaid = { id: "mem_2", metadata: checkout.metadata };
    const pendingRefundData = { payment: { membership_id: "mem_2" } };
    const pendingRefund = await event("refund.created", pendingRefundData, "2027-04-02T00:00:00Z", "ws_test", "refund-retry");
    expect(pendingRefund.status).toBe(503);
    await event("membership.activated", secondPaid, "2027-04-01T00:00:00Z");
    expect(await status("c2")).toBe("active");
    const retriedRefund = await event("refund.created", pendingRefundData, "2027-04-02T00:00:00Z", "ws_test", "refund-retry");
    expect(retriedRefund.status).toBe(200);
    expect(await status("c2")).toBe("refunded");
  });

  it("closes with its extension and erases buyers with it or with its Space", async () => {
    const w = world();
    const { key } = await w.publish();
    await w.join(key, "ann@example.com");
    w.state.status = "disabled";
    expect((await w.visit(key)).status).toBe(404);
    w.state.status = "active";
    await w.owner("", "DELETE");
    expect((await w.visit(key)).status).toBe(404);
    expect((await w.publish()).key).toBe(key);
    await removeMemberSite(w.env, "tenant-a", "space-a", "install-a");
    expect([...w.files.values()].join("")).not.toContain("ann@example.com");
    await w.publish();
    await eraseSpaceSites(w.env, "tenant-a", "space-a");
    expect(w.files.size).toBe(0);
  });
});

/** A business that is not a course: a practice that gives clients documents and takes their requests. */
describe("customer pages for any business", () => {
  const FIELDS = [{ name: "about", label: "What is it about", type: "choice", required: true, options: ["Contract", "Other"] }, { name: "details", label: "Details", type: "long_text" }];
  const portal = { list: { title: "Your documents", items: "files" }, requests: { title: "Ask us", requests: "asks", fields: FIELDS } };

  it("checks what a portal declares", () => {
    expect(extensionMemberPagesProblem(portal)).toBeNull();
    expect(extensionMemberPagesProblem({ list: { items: "files" } })).toBe("invalid_extension_member_pages");
    expect(extensionMemberPagesProblem({ requests: { ...portal.requests, fields: [{ name: "card", label: "Card number", type: "text" }] } })).toBe("extension_form_asks_for_secret");
    expect(extensionMemberPagesProblem({ requests: { ...portal.requests, fields: [{ name: "email", label: "Email", type: "email" }] } })).toBe("invalid_extension_form_field");
    expect(extensionMemberPageTables(portal as never)).toEqual([{ table: "files", columns: ["id", "product_id", "email", "title", "body", "link"] },
      { table: "asks", columns: ["id", "email", "status", "reply", "outside_content", "about", "details"] }]);
  });

  async function opened() {
    const w = world();
    const built = COURSE_BUSINESS_EXTENSIONS.find(item => item.manifest.id === "ext_courses")!;
    const gadget = built.manifest.bundle.primitives[0] as { memberPages?: unknown };
    const before = gadget.memberPages;
    gadget.memberPages = portal;
    Object.assign(w.tables, { files: [
      { id: 1, product_id: "", email: "", title: "For everyone", body: "Opening hours", link: "https://docs.example/a" },
      { id: 2, product_id: "c1", email: "ann@example.com", title: "Ann's contract", body: "", link: "javascript:alert(1)" },
      { id: 3, product_id: "c1", email: "bob@example.com", title: "Bob's contract", body: "", link: "" },
      { id: 4, product_id: "c2", email: "", title: "Club papers", body: "", link: "" }], asks: [] });
    const { key } = await w.publish();
    return { w, key, restore: () => { gadget.memberPages = before; } };
  }

  it("lets the owner add a customer who paid elsewhere, and shows each customer only their own rows", async () => {
    const { w, key, restore } = await opened();
    try {
      expect((await w.owner("/members/add", "POST", { email: "not an address", product_id: "c1" })).status).toBe(400);
      expect((await w.owner("/members/add", "POST", { email: "Ann@Example.com", product_id: "c1" })).status).toBe(201);
      expect(w.mail).toEqual([]);
      await w.send(key, "/signin", { email: "ann@example.com" });
      const token = decodeURIComponent(w.mail.at(-1).body.match(/enter\?t=(\S+)/)![1]);
      const cookie = (await w.send(key, "/enter", { t: token })).headers.get("set-cookie")!.split(";")[0]!;
      const page = await (await w.visit(key, "/learn", cookie)).text();
      expect(page).toContain("Your documents");
      expect(page).toContain("For everyone");
      expect(page).toContain("Ann&#39;s contract");
      expect(page).not.toContain("Bob");
      expect(page).not.toContain("Club papers");
      expect(page).not.toContain("javascript:");

      // A request carries the signed-in address, whatever the form says.
      expect((await w.send(key, "/requests", { about: "Nonsense" }, cookie)).status).toBe(400);
      expect((await w.send(key, "/requests", { about: "Contract", details: "<b>Soon</b>", email: "bob@example.com", status: "done" }, cookie)).status).toBe(303);
      expect(w.tables.asks).toEqual([expect.objectContaining({ email: "ann@example.com", status: "new", reply: "", about: "Contract", outside_content: "site_member" })]);
      Object.assign(w.tables.asks![0]!, { status: "answered", reply: "Ready Friday" });
      w.tables.asks!.push({ id: 900, email: "bob@example.com", status: "new", reply: "", about: "Other", details: "Bob private" });
      const asks = await (await w.visit(key, "/requests", cookie)).text();
      expect(asks).toContain("Ready Friday");
      expect(asks).toContain("&#60;b&#62;Soon");
      expect(asks).not.toContain("Bob private");
      expect((await w.visit(key, "/requests")).status).toBe(303);
      expect((await w.send(key, "/requests", { about: "Contract" }, cookie, "https://evil.example")).status).toBe(403);
    } finally { restore(); }
  });
});
