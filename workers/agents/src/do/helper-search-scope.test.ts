import { describe, expect, it } from "vitest";
import { helperSearchScope } from "./helper-search-scope.js";

const own = async () => false;

describe("who a helper may search as", () => {
  it("starts from the person's own chat and may reach their other chats", async () => {
    expect(await helperSearchScope({ parent: "chat", sharedChat: false, scheduled: false, isShared: own })).toEqual({ parentSessionId: "chat" });
  });
  it("stays inside a chat others can read, a group run, or a schedule's chat", async () => {
    const alone = { parentSessionId: "chat", searchThisChatOnly: true };
    expect(await helperSearchScope({ parent: "chat", sharedChat: false, scheduled: false, isShared: async () => true })).toEqual(alone);
    expect(await helperSearchScope({ parent: "chat", sharedChat: true, scheduled: false, isShared: own })).toEqual(alone);
    expect(await helperSearchScope({ parent: "chat", sharedChat: false, scheduled: true, isShared: own })).toEqual(alone);
  });
  it("names no chat when the run was not given one", async () => {
    expect(await helperSearchScope({ parent: undefined, sharedChat: false, scheduled: true, isShared: own })).toEqual({ searchThisChatOnly: true });
    expect(await helperSearchScope({ parent: "x".repeat(300), sharedChat: false, scheduled: false, isShared: own })).toEqual({});
  });
});
