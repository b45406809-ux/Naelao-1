import { describe, expect, it } from "vitest";
import { withPartnerTools } from "./agent-config.js";
import { PREBUILT_SCRIPTS } from "./prebuilt/index.js";

const db = (status: string) => ({ prepare: () => ({ bind: (space: string, tenant: string) => ({
  first: async () => space === "agency" && tenant === "t1" && status === "approved" ? { ok: 1 } : null }) }) }) as unknown as D1Database;
const bot = (systemPrompt: string) => ({ systemPrompt, scripts: { prebuilt: ["workspace-admin"] } }) as never;
const names = async (prompt: string, status = "approved", space = "agency") =>
  (await withPartnerTools(bot(prompt), db(status), space, "t1")).scripts.prebuilt;

describe("partner tools", () => {
  it("go only to a partner-template bot in an approved partner's Space", async () => {
    expect((await names("then run naelao op partner.invite")).flatMap((name) => Object.keys(PREBUILT_SCRIPTS[name]!.operations))).toContain("partner.invite");
    expect(await names("You help with anything.")).not.toContain("partner");
    expect(await names("call partner.clients", "suspended")).not.toContain("partner");
    expect(await names("call partner.clients", "approved", "someone-else")).not.toContain("partner");
  });
});
