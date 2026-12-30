import { describe, expect, it } from "vitest";
import { HASH_SESSIONS, parseRoute } from "./sessions";

describe("addresses", () => {
  it("opens bots and chats at the current and the older addresses", () => {
    for (const base of ["bots", "projects"]) {
      expect(parseRoute(`${base}/b1`)).toEqual({ kind: "bot", botId: "b1" });
      expect(parseRoute(`${base}/b1/threads/t1`)).toEqual({ kind: "bot", botId: "b1", threadId: "t1" });
      expect(parseRoute(`${base}/b1/chats/t1`)).toEqual({ kind: "bot", botId: "b1", threadId: "t1" });
      expect(parseRoute(`${base}/b1/new`)).toEqual({ kind: "bot", botId: "b1", fresh: true });
    }
  });
  it("sends every address of the old pages somewhere real", () => {
    for (const route of ["dashboard", "dashboard/assistant", "agents", "agents/new", "connectors", "extensions", "plugins", "notifications", "settings", "settings/billing", "knowledge", "files", "workflows", "discover", "approvals", "analytics", "usage", "activity", "members", "spaces", "spaces/s1/departments/d1", "shared-projects", "shared-projects/p1", "threads", "threads/t1", "sessions/x", "projects/all", "help", "hire", "bots/all"])
      expect(parseRoute(route).kind, route).not.toBe("missing");
  });
  it("opens the form for a new project instead of a project called new", () => {
    expect(parseRoute("shared-projects/new")).toEqual({ kind: "hash", name: "projects", rest: ["new"] });
  });
  it("gives every #session its own address", () => {
    expect(new Set(HASH_SESSIONS.map((item) => item.path)).size).toBe(HASH_SESSIONS.length);
    for (const item of HASH_SESSIONS) expect(parseRoute(item.path)).toMatchObject({ kind: "hash", name: item.name });
  });
});
