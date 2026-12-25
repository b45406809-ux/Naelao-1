import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureComposioAuthConfig } from "./composio.js";

const noManaged = () => Response.json({ error: { message: 'Default auth config not found for toolkit "x". Composio does not have managed credentials for this toolkit.' } }, { status: 400 });
function composio(modes: string[]) {
  const posted: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/toolkits/")) return Response.json({ slug: "x", auth_config_details: modes.map((mode) => ({ mode })) });
    const auth = (JSON.parse(String(init?.body)) as { auth_config: Record<string, unknown> }).auth_config;
    posted.push(auth);
    return auth["type"] === "use_composio_managed_auth" ? noManaged() : Response.json({ auth_config: { id: "ac_1" } });
  }));
  return posted;
}
afterEach(() => vi.unstubAllGlobals());

describe("an app Composio has no ready-made sign-in for", () => {
  it("connects with the person's own key when the app takes one", async () => {
    const posted = composio(["API_KEY"]);
    expect(await ensureComposioAuthConfig({ apiKey: "k", toolkitSlug: "firecrawl" })).toBe("ac_1");
    expect(posted[1]).toMatchObject({ type: "use_custom_auth", authScheme: "API_KEY", credentials: {} });
  });

  it("says what is needed when the app only takes its own sign-in app", async () => {
    const posted = composio(["OAUTH2"]);
    await expect(ensureComposioAuthConfig({ apiKey: "k", toolkitSlug: "x" })).rejects.toThrow(/Custom OAuth app/);
    expect(posted).toHaveLength(1);
  });
});
