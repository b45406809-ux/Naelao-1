// The preview's two routes: who gets a link, and that a link stops working when its person loses the project.
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";
import { signPreview } from "./app-preview.js";

const SECRET = "app-preview-route-secret";
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;

function env(member: () => boolean) {
  const asked: string[] = [];
  return { asked, env: {
    PLATFORM_SECRET: SECRET, PREVIEW_BASE_URL: "https://preview.test",
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "space-1", tenant_id: "tenant-a", status: "active" }) }) }) },
    ANALYTICS: { writeDataPoint() {} },
    SPACES_WORKER: { fetch: async (request: Request) => member() && request.headers.get("x-naelao-user-id") === "member-1"
      ? Response.json({ id: "bot-1" }) : new Response("no", { status: 404 }) },
    DYNAMIC_SANDBOX: { idFromName: (n: string) => n, get: () => ({ fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      asked.push(path);
      return path === "/app/state" ? Response.json({ running: true }) : new Response("the app's page", { headers: { "set-cookie": "a=b" } });
    } }) },
  } as never };
}

const link = async (userId: string, e: never) => worker.fetch(new Request("https://agents.test/spaces/space-1/projects/bot-1/app-preview", {
  headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": userId, "x-naelao-role": "product_end_user",
    "x-naelao-internal-token": await mintInternalToken(SECRET, "tenant-a") } }), e, ctx);

describe("app preview routes", () => {
  it("gives a link only to a person who can open the project", async () => {
    const t = env(() => true);
    expect((await link("stranger", t.env)).status).toBe(403);
    expect(t.asked).toEqual([]);
    const answer = await (await link("member-1", t.env)).json<{ url: string }>();
    expect(answer.url).toMatch(/^https:\/\/preview\.test\/p\/[\w-]+\.[\w-]+\/$/);
  });
  it("serves the page boxed in, and refuses it once the person is removed or the link is changed", async () => {
    let member = true;
    const t = env(() => member);
    const token = await signPreview(SECRET, { tenantId: "tenant-a", spaceId: "space-1", projectId: "bot-1", actorId: "member-1" });
    const open = (value: string) => worker.fetch(new Request(`https://agents.test/preview/${value}/`), t.env, ctx);
    const page = await open(token);
    expect(await page.text()).toBe("the app's page");
    expect(page.headers.get("content-security-policy")).toBe("sandbox allow-scripts allow-forms");
    expect(page.headers.get("set-cookie")).toBeNull();
    expect((await open(token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA"))).status).toBe(403);
    member = false;
    const removed = await signPreview(SECRET, { tenantId: "tenant-a", spaceId: "space-1", projectId: "bot-1", actorId: "member-1" }, Date.now() + 1);
    expect((await open(removed)).status).toBe(403);
  });
});
