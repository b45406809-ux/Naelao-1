import { describe, expect, it, vi } from "vitest";
import { checkExtensionAppChoices, extensionAppOptions } from "./extension-apps.js";

const apps = [{ id: "mail", app: "gmail", actions: ["GMAIL_FETCH_EMAILS"], purpose: "Find invoices", required: true }];
const input = { tenantId: "t", spaceId: "s", projectId: "p", userId: "ana", apps };

describe("picking accounts at install", () => {
  it("needs the flag and a pick for each required app, and keeps only what agents accepted", async () => {
    const agents = vi.fn(async (request: Request) => (await request.json() as { serverId: string }).serverId === "good"
      ? Response.json({ ok: true, connectedBy: "ana" }) : Response.json({ ok: false, error_code: "extension_app_actions_missing", missing: ["GMAIL_FETCH_EMAILS"] }));
    const env = { EXTENSION_APPS_ENABLED: "true", PLATFORM_SECRET: "secret", AGENTS_WORKER: { fetch: agents }, SCRIPTS_R2: {} } as never;
    const pick = (choices: unknown, bindings: never = env) => checkExtensionAppChoices(bindings, { ...input, choices });
    expect(await pick({}, { ...(env as object), EXTENSION_APPS_ENABLED: "false" } as never)).toMatchObject({ status: 404 });
    expect(await pick({})).toMatchObject({ refusal: { error_code: "extension_app_choice_required" } });
    expect(agents).not.toHaveBeenCalled();
    expect(await pick({ mail: "other" })).toMatchObject({ refusal: { error_code: "extension_app_actions_missing", actions: ["GMAIL_FETCH_EMAILS"] } });
    expect(await pick({ mail: "good" })).toEqual({ bindings: { mail: { serverId: "good", app: "gmail", connectedBy: "ana", boundBy: "ana" } } });
    expect(await checkExtensionAppChoices(env, { ...input, apps: [], choices: undefined })).toEqual({ bindings: {} });
  });

  it("offers only shared accounts when several people are in the Space", async () => {
    const row = (id: string, shared: number) => ({ id, name: id, app: "gmail", label: null, connected_by: "ana", shared, connector_provider: "composio", auth_type: null });
    const db = (members: object[]) => ({ prepare: (sql: string) => ({ bind: () => ({ all: async () =>
      ({ results: sql.includes("mcp_servers") ? [row("mine", 0), row("ours", 1)] : members }) }) }) }) as unknown as D1Database;
    const ids = async (members: object[]) => (await extensionAppOptions(db(members), "t", "s", apps))[0]!.options.map(option => option.id);
    expect(await ids([{ userId: "ana", role: "owner" }])).toEqual(["mine", "ours"]);
    expect(await ids([{ userId: "ana", role: "owner" }, { userId: "ben", role: "member" }])).toEqual(["ours"]);
  });
});
