import { describe, expect, it } from "vitest";
import { drainSessionNotes, noteTargets, receiveSessionNote, type NoteStorage } from "./session-notes.js";

const storage = (): NoteStorage => {
  const map = new Map<string, unknown>();
  return { get: async <T>(key: string) => map.get(key) as T | undefined, put: async (key, value) => void map.set(key, value), delete: async (key) => map.delete(key) };
};

describe("notes between a bot's sessions", () => {
  it("delivers each note once, to the named session only", async () => {
    const store = storage();
    await receiveSessionNote(store, "a", { from: "b", message: "short paragraphs only", stop: false });
    await receiveSessionNote(store, "a", { from: "b", message: "posting", stop: true });
    expect(await drainSessionNotes(store, "other")).toEqual([]);
    const read = await drainSessionNotes(store, "a");
    expect(read).toHaveLength(2);
    expect(read[1]).toContain("STOP");
    expect(await drainSessionNotes(store, "a")).toEqual([]);
  });

  it("reaches only the person's own sessions", () => {
    const rows = [{ session_id: "aaaaaaaa-1", own: true }, { session_id: "bbbbbbbb-2", own: false }, { session_id: "cccccccc-3", own: true }];
    expect(noteTargets(rows, "all").map((row) => row.session_id)).toEqual(["aaaaaaaa-1", "cccccccc-3"]);
    expect(noteTargets(rows, "aaaaaaaa").map((row) => row.session_id)).toEqual(["aaaaaaaa-1"]);
    expect(noteTargets(rows, "bbbbbbbb-2")).toEqual([]);
    expect(noteTargets(rows, "aaa")).toEqual([]);
  });
});
