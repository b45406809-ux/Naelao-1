import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelAccountDeletion, downloadDataExport, requestAccountDeletion, startDataExport } from "./api/data-export";

const session = { sessionToken: "nps-secret", endUserId: "user-a" };
afterEach(() => { vi.unstubAllGlobals(); });

describe("data export and account deletion API", () => {
  it("sends each call to the signed-in person's own routes", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await startDataExport("space/a", session, "space");
    await requestAccountDeletion("p", session);
    await cancelAccountDeletion("p", session);
    expect(fetch.mock.calls.map(([url, init]) => `${init?.method} ${new URL(url).pathname}`)).toEqual([
      "POST /v1/spaces/space%2Fa/product-users/me/data-exports", "POST /v1/spaces/p/product-users/me/deletion", "DELETE /v1/spaces/p/product-users/me/deletion"]);
  });

  it("downloads with the sign-in headers and says so when the file has expired", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("zip"));
    vi.stubGlobal("fetch", fetch);
    expect(await (await downloadDataExport("p", session, "job-1")).text()).toBe("zip");
    expect((fetch.mock.calls[0]![1]!.headers as Headers).get("authorization")).toBe("Bearer nps-secret");
    fetch.mockResolvedValueOnce(new Response("{}", { status: 410 }));
    await expect(downloadDataExport("p", session, "job-1")).rejects.toMatchObject({ status: 410 });
  });
});
