import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./request";
import { addEntry, afterFailure, AUTO_RESEND_MS, autoResends, claim, entriesFor, getEntry, removeEntry, resumeStep, updateEntry, wasAnswered, type OutboxEntry } from "./outbox";

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
}
beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const entry = (more: Partial<OutboxEntry> = {}): OutboxEntry => ({ id: "m1", owner: "u1:s1", chat: "c1", text: "hi", createdAt: 1_000, ...more });

describe("11.G14 send outbox", () => {
  it("persists an entry with its idempotency key until it is removed", () => {
    addEntry(entry());
    updateEntry("u1:s1", "m1", { sessionId: "sess_1" });
    expect(getEntry("u1:s1", "m1")).toMatchObject({ id: "m1", text: "hi", sessionId: "sess_1" });
    removeEntry("u1:s1", "m1");
    expect(getEntry("u1:s1", "m1")).toBeUndefined();
  });
  it("adding the same id again keeps one entry", () => {
    addEntry(entry());
    addEntry(entry({ text: "again" }));
    expect(entriesFor("u1:s1", "c1", null).map((e) => e.text)).toEqual(["again"]);
  });
  it("lists only this person's entries for this chat, by chat or by session, oldest first", () => {
    addEntry(entry({ id: "b", createdAt: 2 }));
    addEntry(entry({ id: "a", createdAt: 1 }));
    addEntry(entry({ id: "other", chat: "c2" }));
    addEntry(entry({ id: "moved", chat: "old", sessionId: "sess_1", createdAt: 3 }));
    addEntry(entry({ id: "stranger", owner: "u2:s1" }));
    expect(entriesFor("u1:s1", "c1", "sess_1").map((e) => e.id)).toEqual(["a", "b", "moved"]);
  });
  it("keeps entries in memory when storage refuses the write", () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem: () => {} });
    addEntry(entry({ id: "kept", owner: "full:s" }));
    expect(getEntry("full:s", "kept")?.text).toBe("hi");
    removeEntry("full:s", "kept");
    expect(getEntry("full:s", "kept")).toBeUndefined();
  });
  it("marks a refusal for a manual retry and a dropped connection for resending", () => {
    expect(afterFailure(new ApiError("down", 0, "network_error"))).toMatchObject({ refused: false });
    expect(afterFailure(new ApiError("busy", 503))).toMatchObject({ refused: false });
    expect(afterFailure(new ApiError("slow down", 429))).toMatchObject({ refused: false });
    expect(afterFailure(new ApiError("no credits", 402))).toMatchObject({ refused: true, runDispatched: false });
    // Unknown outcome: whether the run started stays as it was.
    expect(afterFailure(new ApiError("down", 0))).not.toHaveProperty("runDispatched");
  });
  it("resends by itself only recent entries the server did not refuse", () => {
    expect(autoResends(entry(), 2_000)).toBe(true);
    expect(autoResends(entry({ refused: true }), 2_000)).toBe(false);
    expect(autoResends(entry(), 1_000 + AUTO_RESEND_MS + 1)).toBe(false);
  });
  it("knows a message was answered when an assistant reply follows it", () => {
    const list = [{ id: "u", role: "user" }, { id: "a", role: "assistant" }, { id: "v", role: "user" }];
    expect(wasAnswered(list, "u")).toBe(true);
    expect(wasAnswered(list, "v")).toBe(false);
    expect(wasAnswered(list, "gone")).toBe(false);
    expect(wasAnswered(list, undefined)).toBe(false);
  });
  it("never starts a run by itself when the first start may have happened", () => {
    const sent = entry({ runDispatched: true, messageId: "u" });
    const no = { answered: false, running: false, manual: false };
    expect(resumeStep(sent, no)).toBe("ask");
    expect(resumeStep(sent, { ...no, manual: true })).toBe("send");
    expect(resumeStep(sent, { ...no, answered: true, manual: true })).toBe("drop");
    expect(resumeStep(sent, { ...no, running: true })).toBe("drop");
    expect(resumeStep(entry(), no)).toBe("send");
    expect(resumeStep(entry(), { ...no, running: true })).toBe("wait");
  });
  it("leaves a message of one session out of another", () => {
    addEntry(entry({ id: "a", chat: "bot:new", sessionId: "sess_1" }));
    addEntry(entry({ id: "b", chat: "bot:#x", sessionId: "sess_1" }));
    expect(entriesFor("u1:s1", "bot:new", null)).toEqual([]);
    expect(entriesFor("u1:s1", "bot:new", "sess_2")).toEqual([]);
    expect(entriesFor("u1:s1", "bot:#x", null).map((e) => e.id)).toEqual(["b"]);
  });
  it("lets only one sender hold an entry at a time", async () => {
    const release = await claim("m1");
    expect(release).toBeTruthy();
    expect(await claim("m1")).toBeNull();
    release!();
    const again = await claim("m1");
    expect(again).toBeTruthy();
    again!();
  });
});
