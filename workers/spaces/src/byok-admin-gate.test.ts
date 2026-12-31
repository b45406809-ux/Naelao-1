import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { requireTeamAdminToWrite } from "./byok-admin-gate.js";

const app = new Hono();
app.use("*", requireTeamAdminToWrite);
app.all("*", (c) => c.json({ ok: true }));
const status = async (method: string, role: string) => (await app.request("/", { method, headers: { "x-naelao-role": role } })).status;

describe("team sign-ins and own keys", () => {
  it("lets only owners and admins write, and anyone read", async () => {
    expect(await status("PUT", "member")).toBe(403);
    expect(await status("DELETE", "viewer")).toBe(403);
    expect(await status("POST", "")).toBe(403);
    expect(await status("PUT", "admin")).toBe(200);
    expect(await status("PUT", "product_end_user")).toBe(200);
    expect(await status("GET", "viewer")).toBe(200);
  });
});
