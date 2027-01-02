import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { app } from "./index.js";

const secret = "assistant-skill-md-route-test";
const headers = async () => ({
  "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "u1",
  "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
});

function env(role: string) {
  const files = new Map<string, string>();
  const object = (key: string) => {
    if (!files.has(key)) return null;
    const bytes = new TextEncoder().encode(files.get(key)!);
    return { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer };
  };
  return { files, env: {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ role }) }) }) },
    SCRIPTS_R2: {
      head: async (key: string) => object(key), get: async (key: string) => object(key),
      put: async (key: string, value: string) => { files.set(key, String(value)); return {}; },
      list: async () => ({ objects: [...files.keys()].map((key) => ({ key })), truncated: false }),
    },
  } as never };
}
const skill = "---\nname: weekly-report\ndescription: Write the weekly report\n---\n# Steps\n1. Read sales";
const importSkill = async (bindings: never, markdown: string) => app.request("/spaces/s1/assistant/skills/import",
  { method: "POST", headers: await headers(), body: JSON.stringify({ markdown }) }, bindings);

describe("assistant SKILL.md import and export", () => {
  it("stores an admin's skill and gives the same file back", async () => {
    const f = env("admin");
    expect((await importSkill(f.env, skill)).status).toBe(201);
    expect((await importSkill(f.env, skill)).status).toBe(409);
    const exported = await app.request("/spaces/s1/assistant/skills/weekly-report/export", { headers: await headers() }, f.env);
    expect(await exported.json()).toEqual({ name: "weekly-report", markdown: skill, version: 1, editable: true, history: [] });
  });

  it("refuses a member, a bad file and a dot name, writing nothing", async () => {
    const member = env("member");
    expect((await importSkill(member.env, skill)).status).toBe(403);
    const admin = env("admin");
    expect((await importSkill(admin.env, "no frontmatter")).status).toBe(400);
    expect((await importSkill(admin.env, "---\nname: ..\ndescription: x\n---\ny")).status).toBe(400);
    expect(member.files.size + admin.files.size).toBe(0);
  });

  it("edits a written skill, keeps the earlier wording and refuses a stale save", async () => {
    const f = env("admin");
    await importSkill(f.env, skill);
    const edit = async (markdown: string, version: number) => app.request("/spaces/s1/assistant/skills/weekly-report/edit",
      { method: "POST", headers: await headers(), body: JSON.stringify({ markdown, version }) }, f.env);
    const next = skill.replace("Read sales", "Read refunds");
    expect((await edit(next, 1)).status).toBe(200);
    expect((await edit(skill, 1)).status).toBe(409);
    expect((await edit(skill.replace("weekly-report", "other"), 2)).status).toBe(400);
    const exported = await (await app.request("/spaces/s1/assistant/skills/weekly-report/export", { headers: await headers() }, f.env)).json();
    expect(exported).toMatchObject({ markdown: next, version: 2, history: [{ version: 1, body: "# Steps\n1. Read sales" }] });
    const member = env("member");
    expect((await app.request("/spaces/s1/assistant/skills/weekly-report/edit", { method: "POST", headers: await headers(), body: "{}" }, member.env)).status).toBe(403);
  });
});
