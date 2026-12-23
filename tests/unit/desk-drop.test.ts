import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mintInternalToken, readDeskSession } from "@naelao/http";
import { registerDeskDropRoutes } from "../../workers/spaces/src/routes/desk-drop.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

async function harness() {
  const db = createFakeD1([
    "CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, parent_space_id TEXT, product_id TEXT); INSERT INTO spaces VALUES ('space','tenant','active',NULL,NULL);",
    "CREATE TABLE products (id TEXT PRIMARY KEY, status TEXT NOT NULL); INSERT INTO products VALUES ('space','active');",
    readFileSync(new URL("../../infra/migrations/0085_desk_drop.sql", import.meta.url), "utf8"),
    readFileSync(new URL("../../infra/migrations/0358_desk_drop_confirmation.sql", import.meta.url), "utf8"),
  ]);
  let authorized = true; let opened = 0; let revoked = 0;
  const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "secret", PRODUCT_SHELL_URL: "https://shell.example" };
  const app = new Hono<{ Bindings: typeof env }>();
  registerDeskDropRoutes(app, {
    async verifyContact(_env, _space, _tenant, _channel, contact) { return contact === "verified" ? "user" : null; },
    async openSession() { if (!authorized) return null; opened++; return { token: "nps_test", expiresAt: new Date(Date.now() + 86400000).toISOString(), productId: "space", slug: "studio" }; },
    async verifySession() { return authorized; }, async revokeSession() { revoked++; },
  });
  const internal = await mintInternalToken("secret", "tenant");
  const issue = (contact = "verified", challengeId?: string) => app.request("/internal/desk-drop/issue", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": internal }, body: JSON.stringify({ spaceId: "space", channel: "whatsapp", contact, projectId: "project", challengeId }) }, env);
  const confirm = (approve: boolean, contact = "verified") => app.request("/internal/desk-drop/confirm", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": internal }, body: JSON.stringify({ spaceId: "space", channel: "whatsapp", contact, projectId: "project", approve }) }, env);
  const redeem = (token?: string, cookie?: string) => app.request("/desk-drop/redeem", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(token ? { token } : {}) }, env);
  return { app, env, db, issue, confirm, redeem, opened: () => opened, revoked: () => revoked, revoke: () => { authorized = false; } };
}
describe("Desk-Drop atomic desktop broker", () => {
  it("requires a verified executive, ignores prefetch and allows only one redemption", async () => {
    const h = await harness();
    expect((await h.issue("stranger")).status).toBe(403);
    const { token } = await (await h.issue()).json<{ token: string }>();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect((await h.app.request(`/desk-drop/redeem?token=${token}`, {}, h.env)).status).toBe(200);
    expect(h.opened()).toBe(0);
    const responses = await Promise.all([h.redeem(token), h.redeem(token)]);
    expect(responses.map(res => res.status).sort()).toEqual([303, 410]);
    expect(h.opened()).toBe(1);
    const success = responses.find(res => res.status === 303)!;
    expect(success.headers.get("set-cookie")).toContain("HttpOnly; Secure; SameSite=None");
    expect(success.headers.get("location")).toBe("https://shell.example/p/studio/projects/project");
    const cookie = success.headers.get("set-cookie")!.split(";")[0]!;
    expect(readDeskSession(cookie)).toMatchObject({ userId: "user", token: "nps_test" });
    expect((await h.app.request("/desk-drop/session?productId=other", { headers: { cookie } }, h.env)).status).toBe(401);
    expect(await (await h.app.request("/desk-drop/session?productId=space", { headers: { cookie } }, h.env)).json()).toMatchObject({ session_token: "cookie" });
    await h.app.request("/desk-drop/logout", { method: "POST", headers: { cookie } }, h.env); expect(h.revoked()).toBe(1);
    h.db.db.close();
  });
  it("fails closed after expiry or a membership change before redemption", async () => {
    const h = await harness(); const first = await (await h.issue()).json<{ token: string }>();
    h.db.db.exec("UPDATE desk_drop_tickets SET expires_at = 0");
    expect((await h.redeem(first.token)).status).toBe(410);
    const second = await (await h.issue()).json<{ token: string }>(); h.revoke();
    expect((await h.redeem(second.token)).status).toBe(403); expect(h.opened()).toBe(0);
    h.db.db.close();
  });
  it("binds phone approval to the requesting browser's private challenge cookie", async () => {
    const h = await harness();
    const challenge = await h.app.request("/desk-drop/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId: "space" }) }, h.env);
    const cookie = challenge.headers.get("set-cookie")!.split(";")[0]!;
    const { command } = await challenge.json<{ command: string }>(); const id = command.slice("desktop dd_".length);
    expect((await h.redeem(undefined, cookie)).status).toBe(410);
    const waiting = await h.issue("verified", id);
    expect(waiting.status).toBe(202);
    expect(await waiting.json()).toMatchObject({ confirm_required: true });
    expect((await h.issue("verified", id)).status).toBe(410);
    expect((await h.redeem(undefined, cookie)).status).toBe(410); // nothing is issued before the YES
    expect((await h.confirm(true, "stranger")).status).toBe(404);
    expect((await h.confirm(true)).status).toBe(201);
    expect((await h.confirm(true)).status).toBe(404);
    expect((await h.redeem()).status).toBe(400);
    expect((await h.redeem(undefined, cookie)).status).toBe(303);
    h.db.db.close();
  });
  it("gives an approval its own time to be opened, and tells a person plainly when it has passed", async () => {
    const h = await harness();
    const challenge = await h.app.request("/desk-drop/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId: "space" }) }, h.env);
    expect(challenge.headers.get("set-cookie")).toContain("Max-Age=180");
    const cookie = challenge.headers.get("set-cookie")!.split(";")[0]!;
    const { command } = await challenge.json<{ command: string }>();
    expect((await h.issue("verified", command.slice("desktop dd_".length))).status).toBe(202);
    // The YES arrives in the last seconds of the code's life.
    h.db.db.exec(`UPDATE desk_drop_challenges SET expires_at = ${Date.now() + 2_000}`);
    expect((await h.confirm(true)).status).toBe(201);
    const left = h.db.db.prepare("SELECT expires_at - ? AS ms FROM desk_drop_tickets").get(Date.now()) as { ms: number };
    expect(left.ms).toBeGreaterThan(80_000);
    const page = await h.app.request("/desk-drop/redeem", { method: "POST", headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded" } }, h.env);
    expect(page.status).toBe(400);
    expect(await page.text()).toContain("This sign-in expired");
    h.db.db.close();
  });
  it("never signs the browser in after NO, names the device, and bounds the request", async () => {
    const h = await harness();
    const challenge = await h.app.request("/desk-drop/challenge", { method: "POST", headers: { "content-type": "application/json", "cf-ipcountry": "PT", "user-agent": "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36" }, body: JSON.stringify({ productId: "space" }) }, h.env);
    expect(challenge.headers.get("set-cookie")).toContain("SameSite=Lax");
    const cookie = challenge.headers.get("set-cookie")!.split(";")[0]!;
    const id = (await challenge.json<{ command: string }>()).command.slice("desktop dd_".length);
    expect(await (await h.issue("verified", id)).json()).toMatchObject({ requester: "Chrome on Windows, from PT" });
    expect(await (await h.confirm(false)).json()).toMatchObject({ rejected: true });
    expect((await h.confirm(true)).status).toBe(404);
    expect((await h.redeem(undefined, cookie)).status).toBe(410);
    const huge = await h.app.request("/desk-drop/challenge", { method: "POST", body: JSON.stringify({ productId: "x".repeat(2000) }) }, h.env);
    expect(huge.status).toBe(413);
    const start = () => h.app.request("/desk-drop/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ productId: "space" }) }, h.env);
    for (let i = 0; i < 120; i += 1) await start();
    expect((await start()).status).toBe(429);
    h.db.db.close();
  });
});
