import { describe, expect, it } from "vitest";
import {
  applicableBotAppLevels,
  canEditBotAppGrant,
  decideBotAppAction,
  effectiveBotAppLevel,
  isBotAppVisible,
  type BotAppGrantRow,
} from "./index.js";

const rows: BotAppGrantRow[] = [
  { app_key: "notion", project_id: "bot-a", owner_user_id: "", level: "read" },
  { app_key: "notion", project_id: "bot-b", owner_user_id: "", level: "no_access" },
  { app_key: "gmail", project_id: "bot-a", owner_user_id: "user-1", level: "asks_first" },
];

describe("bot app grant resolution", () => {
  it("defaults to today's behaviour when no row exists", () => {
    expect(applicableBotAppLevels(rows, { appKey: "slack", projectId: "bot-a" })).toEqual([]);
    expect(decideBotAppAction([], "write")).toBe("allow");
    expect(decideBotAppAction([], "read")).toBe("allow");
    expect(isBotAppVisible([])).toBe(true);
    expect(effectiveBotAppLevel(rows, { appKey: "slack", projectId: "bot-a", ownerUserId: "" })).toBe("read_write");
  });

  it("maps each level to allow, approval or deny", () => {
    expect(decideBotAppAction(["read_write"], "write")).toBe("allow");
    expect(decideBotAppAction(["read"], "read")).toBe("allow");
    expect(decideBotAppAction(["read"], "write")).toBe("deny");
    expect(decideBotAppAction(["asks_first"], "read")).toBe("approval");
    expect(decideBotAppAction(["asks_first"], "write")).toBe("approval");
    expect(decideBotAppAction(["no_access"], "read")).toBe("deny");
    expect(isBotAppVisible(["no_access"])).toBe(false);
  });

  it("takes the most restrictive applicable level and fails closed on unknown levels", () => {
    expect(decideBotAppAction(["read", "asks_first"], "read")).toBe("approval");
    expect(decideBotAppAction(["read", "asks_first"], "write")).toBe("deny");
    expect(decideBotAppAction(["mystery"], "read")).toBe("deny");
    expect(isBotAppVisible(["mystery"])).toBe(false);
  });

  it("applies business rows to every run and personal rows only to their owner", () => {
    expect(applicableBotAppLevels(rows, { appKey: "notion", projectId: "bot-a", userId: "user-9" })).toEqual(["read"]);
    expect(applicableBotAppLevels(rows, { appKey: "gmail", projectId: "bot-a", userId: "user-1" })).toEqual(["asks_first"]);
    expect(applicableBotAppLevels(rows, { appKey: "gmail", projectId: "bot-a", userId: "user-2" })).toEqual([]);
    expect(applicableBotAppLevels(rows, { appKey: "gmail", projectId: "bot-a" })).toEqual([]);
    expect(applicableBotAppLevels(rows, { appKey: "notion", projectId: "" })).toEqual([]);
  });
});

describe("bot app grant permissions", () => {
  it("lets only Space owners and admins change business connections", () => {
    expect(canEditBotAppGrant({ personal: false, callerRole: "owner" })).toBe(true);
    expect(canEditBotAppGrant({ personal: false, callerRole: "admin" })).toBe(true);
    expect(canEditBotAppGrant({ personal: false, callerRole: "member" })).toBe(false);
    expect(canEditBotAppGrant({ personal: false, callerRole: "viewer" })).toBe(false);
  });

  it("lets a member change their own personal connection", () => {
    expect(canEditBotAppGrant({ personal: true, callerRole: "member" })).toBe(true);
    expect(canEditBotAppGrant({ personal: true, callerRole: "viewer" })).toBe(false);
  });
});
