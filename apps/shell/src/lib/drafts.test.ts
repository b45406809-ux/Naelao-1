import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatDraftKey, loadDraft, saveDraft } from "./drafts";

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
}
beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

describe("D22.M2.2 composer draft saved per chat", () => {
  it("keys a draft by person, Space and chat", () => {
    const keys = [
      chatDraftKey("u1", "s1", "sess_a", "bot"),
      chatDraftKey("u1", "s1", "sess_b", "bot"),
      chatDraftKey("u2", "s1", "sess_a", "bot"),
      chatDraftKey("u1", "s2", "sess_a", "bot"),
    ];
    expect(new Set(keys).size).toBe(4);
  });
  it("keeps the new chat of a bot under one key across reloads", () => {
    expect(chatDraftKey("u1", "s1", null, "bot_1:new:1111")).toBe(chatDraftKey("u1", "s1", null, "bot_1:new:2222"));
    expect(chatDraftKey("u1", "s1", null, "bot_1:new:1111")).not.toBe(chatDraftKey("u1", "s1", null, "bot_2:new:1111"));
  });
  it("saves and reads back each chat's own words; empty text removes them", () => {
    saveDraft("a", "hello");
    saveDraft("b", "there");
    expect(loadDraft("a")).toBe("hello");
    expect(loadDraft("b")).toBe("there");
    saveDraft("a", "");
    expect(loadDraft("a")).toBe("");
  });
  it("keeps the words for this page when storage is unavailable", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } });
    expect(() => saveDraft("a", "x")).not.toThrow();
    expect(loadDraft("a")).toBe("x");
    saveDraft("a", "");
  });
});
