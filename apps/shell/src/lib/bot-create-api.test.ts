import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotProject } from "./api";

describe("ordinary Hire-a-bot API request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends one name/job create request without caller-selected kind or layout", async () => {
    const fetch = vi.fn(async () => Response.json({ id: "bot-1", name: "Booking helper", kind: "DualPane" }));
    vi.stubGlobal("fetch", fetch);
    await createBotProject("space-a", { sessionToken: "nps_test", endUserId: "owner-a" }, "Booking helper", "Confirm new bookings");

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:8787/v1/spaces/space-a/projects");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer nps_test");
    expect(new Headers(init.headers).get("x-naelao-end-user-id")).toBe("owner-a");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Booking helper", description: "Confirm new bookings" });
  });
});
