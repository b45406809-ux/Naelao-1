import { describe, expect, it } from "vitest";
import { askApp, boxed, PREVIEW_LINK_MS, readPreview, signPreview } from "./app-preview.js";

const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "person" };

describe("the link to a running app", () => {
  it("names one project, expires, and cannot be altered", async () => {
    const token = await signPreview("secret", scope, 1000);
    expect(await readPreview("secret", token, 2000)).toEqual(scope);
    expect(await readPreview("secret", token, 1001 + PREVIEW_LINK_MS)).toBeNull();
    expect(await readPreview("other", token, 2000)).toBeNull();
    const [, mac] = token.split(".");
    expect(await readPreview("secret", `${btoa('["tenant","space","another","person",9e15]').replaceAll("=", "")}.${mac}`, 2000)).toBeNull();
  });

  it("asks that project's computer, and no other", async () => {
    let name = "", seen: Request | undefined;
    const namespace = { idFromName: (value: string) => { name = value; return value; }, get: () => ({ fetch: async (request: Request) => { seen = request; return new Response("ok"); } }) } as never;
    await askApp(namespace, "secret", scope, "/app/http/index.html");
    expect(name).toContain("project");
    expect(JSON.parse(seen!.headers.get("x-naelao-container-scope")!)).toMatchObject({ projectId: "project", tenantId: "tenant" });
  });

  it("boxes every page in", () => {
    const answer = boxed(new Response("<p>", { headers: { "set-cookie": "a=1", "content-security-policy": "default-src *", "content-type": "text/html" } }));
    expect(answer.headers.get("set-cookie")).toBeNull();
    expect(answer.headers.get("content-security-policy")).toBe("sandbox allow-scripts allow-forms");
    expect(answer.headers.get("content-type")).toBe("text/html");
  });
});
