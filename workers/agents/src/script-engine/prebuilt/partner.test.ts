import { describe, expect, it, vi } from "vitest";
import { partner } from "./partner.js";

function context(overrides: Record<string, unknown> = {}, status = 200) {
  const fetch = vi.fn(async (_request: Request) => Response.json(status === 200 ? { clients: [] } : { error_code: "partner_not_approved" }, { status }));
  return { fetch, ctx: { env: { spacesWorker: { fetch }, platformSecret: "secret", tenantId: "t1", spaceId: "agency", userId: "u1", projectId: "p-acme", ...overrides } } as never };
}

describe("partner operations", () => {
  it("calls the public partner routes of this Space only, as the acting person", async () => {
    const t = context();
    await partner.operations["partner.clients"]!({ spaceId: "someone-else" }, t.ctx);
    const request = t.fetch.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe("/spaces/agency/partner-clients");
    expect(request.headers.get("x-naelao-user-id")).toBe("u1");
    expect(request.headers.get("x-naelao-role")).toBe("product_end_user");
  });

  it("ties an invite to the Project it was made in", async () => {
    const t = context();
    await partner.operations["partner.invite"]!({ label: "Acme" }, t.ctx);
    expect(await t.fetch.mock.calls[0]![0].json()).toEqual({ label: "Acme", project_id: "p-acme" });
  });

  it("refuses without a person, with a bad client id or limit, and passes on a refusal", async () => {
    const run = (op: string, args: Record<string, unknown>, t = context()) => Promise.resolve().then(() => partner.operations[op]!(args, t.ctx));
    await expect(run("partner.clients", {}, context({ userId: undefined }))).rejects.toThrow("acting person");
    await expect(run("partner.set_limit", { client_id: "../partner-links/x", credits: 5 })).rejects.toThrow("client_id");
    await expect(run("partner.set_limit", { client_id: `pcl_${"a".repeat(32)}`, credits: -1 })).rejects.toThrow("credits");
    await expect(run("partner.clients", {}, context({}, 403))).rejects.toThrow("partner_not_approved");
  });
});
