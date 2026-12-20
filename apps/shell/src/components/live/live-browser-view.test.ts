import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/request";
import { engineLabel, liveBrowserError, pickLiveBrowser } from "./LiveBrowserView";
import type { LiveBrowserSession } from "@/lib/api";

const now = Date.now();
const session = (id: string, updated: number, expires = now + 60_000): LiveBrowserSession => ({
  id, url: "https://example.com/", title: "Example", engine: "kitesurf", control: "agent", agent_id: "a", run_id: "r", updated_at: updated, expires_at: expires,
});

describe("live browser view (D08b.M3.i)", () => {
  it("shows the newest open browser the agent used in the last ten minutes", () => {
    expect(pickLiveBrowser([session("old", now - 60_000), session("new", now - 1_000)], now)?.id).toBe("new");
    expect(pickLiveBrowser([session("stale", now - 11 * 60_000)], now)).toBeUndefined();
    expect(pickLiveBrowser([session("expired", now, now - 1)], now)).toBeUndefined();
  });

  it("names the browser rung and explains failures plainly", () => {
    expect(engineLabel("kitesurf")).toBe("Fast reader");
    expect(engineLabel("chromium")).toBe("Chromium");
    expect(liveBrowserError(new ApiError("x", 422, "browser_session_closed"))).toBe("This browser has closed.");
    expect(liveBrowserError(new ApiError("x", 422, "browser_live_view_requires_chromium"))).toContain("no live view");
    expect(liveBrowserError(new Error("network"))).toContain("Try again");
  });
});
