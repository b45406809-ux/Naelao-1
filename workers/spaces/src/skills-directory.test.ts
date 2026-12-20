import { describe, expect, it, vi } from "vitest";
import { forwardSkillsDirectory } from "./skills-directory.js";

// H3: the skills directory for a Space the caller is a member of. The route is Space-scoped (the
// membership check runs first, in index.ts); this forwards to the agents handler with the verified
// tenant and an internal token. A product end user must never reach another Space's templates.
describe("skills directory forwarding (H3)", () => {
  const mint = vi.fn(async (_secret: string, tenant: string) => `token-for-${tenant}`);

  it("forwards the Space with the tenant and an internal token", async () => {
    const seen: Request[] = [];
    const agents = { fetch: vi.fn(async (request: Request) => { seen.push(request); return Response.json({ skills: [], count: 0 }); }) };
    const res = await forwardSkillsDirectory({ agents, platformSecret: "secret", tenantId: "tenant-1", spaceId: "space-1", mint });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skills: [], count: 0 });
    expect(seen).toHaveLength(1);
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/skills/directory");
    expect(url.searchParams.get("space_id")).toBe("space-1");
    expect(seen[0]!.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
    expect(seen[0]!.headers.get("x-naelao-internal-token")).toBe("token-for-tenant-1");
    expect(mint).toHaveBeenCalledWith("secret", "tenant-1");
  });

  it("answers 503 when the agents worker is not bound", async () => {
    const res = await forwardSkillsDirectory({ agents: undefined, platformSecret: "secret", tenantId: "tenant-1", spaceId: "space-1", mint });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error_code: "unavailable" });
  });

  it("encodes the Space id so it cannot add query parameters", async () => {
    let url = "";
    const agents = { fetch: vi.fn(async (request: Request) => { url = request.url; return Response.json({ skills: [] }); }) };
    await forwardSkillsDirectory({ agents, platformSecret: "secret", tenantId: "tenant-1", spaceId: "space-1&template_id=other", mint });
    expect(new URL(url).searchParams.get("space_id")).toBe("space-1&template_id=other");
    expect(new URL(url).searchParams.has("template_id")).toBe(false);
  });
});
