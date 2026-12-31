import { describe, expect, it } from "vitest";
import { readSpaceDefaultLanguage, writeSpaceDefaultLanguage } from "./space-default-language.js";

function db() {
  const rows = new Map<string, string>();
  return { rows, db: { prepare: (sql: string) => ({ bind: (...args: string[]) => ({
    first: async () => rows.has(args[1]!) ? { language: rows.get(args[1]!) } : null,
    run: async () => { if (/^DELETE/.test(sql)) rows.delete(args[1]!); else rows.set(args[0]!, args[2]!); return { success: true }; },
  }) }) } as unknown as D1Database };
}

describe("D22.M6.1 a Space's default language for new members", () => {
  it("saves a valid tag, reads it back and clears it", async () => {
    const store = db();
    expect(await readSpaceDefaultLanguage(store.db, "t1", "s1")).toBeNull();
    expect(await writeSpaceDefaultLanguage(store.db, "t1", "s1", "fr-ca")).toEqual({ ok: true, default_language: "fr-CA" });
    expect(await readSpaceDefaultLanguage(store.db, "t1", "s1")).toBe("fr-CA");
    expect(await writeSpaceDefaultLanguage(store.db, "t1", "s1", null)).toEqual({ ok: true, default_language: null });
    expect(store.rows.size).toBe(0);
  });
  it("refuses anything else", async () => {
    for (const bad of ["not a tag!", 5, undefined]) expect((await writeSpaceDefaultLanguage(db().db, "t1", "s1", bad)).ok).toBe(false);
  });
});
