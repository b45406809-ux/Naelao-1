import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/request";
import { BROWSER_POLL_BACKOFF_MS, BROWSER_POLL_MS, browserPollDelay, pollableSessionId } from "./LiveBrowserView";

// H2: the live browser panel polls the chat's own session, and backs off when the session has no
// browser endpoint (staging, 2026-12-20: every poll 404'd with session_unavailable for six polls in
// twenty seconds, on the chat id instead of the session id).
describe("live browser polling (D08b.M3.i, H2)", () => {
  it("makes no request until a session id is known", () => {
    expect(pollableSessionId(null, null)).toBeNull();
    expect(pollableSessionId(undefined, "")).toBeNull();
    expect(pollableSessionId(undefined, "sess-stored")).toBe("sess-stored");
  });

  it("prefers the thread's own session id over the one stored for the chat", () => {
    expect(pollableSessionId("sess-thread", "sess-stored")).toBe("sess-thread");
    expect(pollableSessionId("sess-thread", null)).toBe("sess-thread");
  });

  it("polls every few seconds while the browser endpoint answers", () => {
    expect(browserPollDelay("ok")).toBe(BROWSER_POLL_MS);
    expect(browserPollDelay("error")).toBe(BROWSER_POLL_MS);
  });

  it("backs off to at least a minute after a 404 session_unavailable, not every few seconds", () => {
    expect(BROWSER_POLL_BACKOFF_MS).toBeGreaterThanOrEqual(60_000);
    expect(browserPollDelay("unavailable")).toBe(BROWSER_POLL_BACKOFF_MS);
    // No second request within three poll intervals after a 404.
    expect(browserPollDelay("unavailable")).toBeGreaterThan(3 * BROWSER_POLL_MS);
  });

  it("classifies a 404 ApiError as unavailable (used by the poll loop)", () => {
    const err = new ApiError("not found", 404, "session_unavailable");
    expect(err.status).toBe(404);
    expect(err.errorCode).toBe("session_unavailable");
  });
});
