import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { app } from "./index.js";

const secret = "bot-files-route-test";
const headers = async () => ({
  "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "u1",
  "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
});

function env(access: Response | (() => Response)) {
  const asked: string[] = [];
  return { asked, env: {
    PLATFORM_SECRET: secret,
    SPACES_WORKER: { fetch: async (request: Request) => { asked.push(request.url); return typeof access === "function" ? access() : access; } },
    SCRIPTS_R2: { head: async () => null, get: async () => null, put: async () => ({ etag: "e" }) },
  } as never };
}
const path = "/spaces/s1/projects/p1/assistant/bot-files";

describe("bot files routes (Part 34)", () => {
  it("gives a manager both files, without the log unless it is theirs alone", async () => {
    const f = env(() => Response.json({ manage: true, log: false, agent_id: "naelao-agent" }));
    const response = await app.request(path, { headers: await headers() }, f.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ instructions: { text: "", versions: 0, max: 12_000 }, notes: { max: 8_000 }, log: null, role: null });
    expect(f.asked[0]).toContain("/internal/spaces/s1/projects/p1/files-access?user_id=u1");
  });

  it("refuses everyone else, and when unsure", async () => {
    for (const answer of [() => Response.json({ manage: false }), () => new Response("down", { status: 500 })]) {
      const f = env(answer);
      expect((await app.request(path, { headers: await headers() }, f.env)).status).toBe(403);
      expect((await app.request(`${path}/instructions`, { method: "POST", headers: await headers(), body: JSON.stringify({ text: "x", base_hash: "h" }) }, f.env)).status).toBe(403);
    }
  });

  it("saves nothing when notes would lose text, and says what would be kept", async () => {
    const f = env(() => Response.json({ manage: true, log: false, agent_id: null }));
    const response = await app.request(`${path}/notes`, { method: "POST", headers: await headers(), body: JSON.stringify({ text: "loose\n## Goal\n\nShip", base_hash: "h" }) }, f.env);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "text_trimmed", text: expect.stringContaining("Ship") });
  });

  it("refuses a save from an older text", async () => {
    const f = env(() => Response.json({ manage: true, log: false, agent_id: null }));
    const response = await app.request(`${path}/instructions`, { method: "POST", headers: await headers(), body: JSON.stringify({ text: "x", base_hash: "old" }) }, f.env);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "file_changed", current: { text: "" } });
  });

  it("D34.07: lists each role's file and saves guests' own, refusing other names", async () => {
    const f = env(() => Response.json({ manage: true, log: false, agent_id: null }));
    const body = await (await app.request(path, { headers: await headers() }, f.env)).json() as { roles: Record<string, unknown> };
    expect(Object.keys(body.roles).sort()).toEqual(["admin", "guest", "member", "owner", "viewer"]);
    const post = async (file: string) => (await app.request(`${path}/${file}`, { method: "POST", headers: await headers(), body: JSON.stringify({ text: "x", base_hash: "old" }) }, f.env)).status;
    expect(await post("instructions-guest")).toBe(409);
    expect(await post("instructions-root")).toBe(404);
  });
});
