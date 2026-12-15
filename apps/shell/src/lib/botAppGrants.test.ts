import { describe, expect, it } from "vitest";
import type { BotAppGrant } from "@/lib/api";
import { applyCellChange, canEditCell, cellLevel, withCellLevel } from "./botAppGrants";

const cell = { app_key: "notion", project_id: "bot-a", personal: false };

describe("Who can touch what grid state", () => {
  it("shows today's default when a cell has no grant", () => {
    expect(cellLevel([], cell)).toBe("read_write");
    expect(cellLevel([{ ...cell, level: "read" }], cell)).toBe("read");
    expect(cellLevel([{ ...cell, personal: true, level: "no_access" }], cell)).toBe("read_write");
  });

  it("removes the row when a cell returns to Read & write", () => {
    const grants: BotAppGrant[] = [{ ...cell, level: "asks_first" }];
    expect(withCellLevel(grants, cell, "read_write")).toEqual([]);
    expect(withCellLevel([], cell, "no_access")).toEqual([{ ...cell, level: "no_access" }]);
  });

  it("only lets owners/admins edit business cells and owners edit their personal cells", () => {
    expect(canEditCell(null, false)).toBe(false);
    expect(canEditCell({ can_edit_business: false, can_edit_personal: true }, false)).toBe(false);
    expect(canEditCell({ can_edit_business: false, can_edit_personal: true }, true)).toBe(true);
    expect(canEditCell({ can_edit_business: true, can_edit_personal: true }, false)).toBe(true);
  });

  it("updates optimistically and keeps the change when saving works", async () => {
    let state: BotAppGrant[] = [];
    const seenDuringSave: BotAppGrant[][] = [];
    const result = await applyCellChange({
      grants: state, cell, level: "read",
      setGrants: (update) => { state = update(state); },
      save: async () => { seenDuringSave.push(state); },
    });
    expect(result).toEqual({ ok: true });
    expect(seenDuringSave[0]).toEqual([{ ...cell, level: "read" }]);
    expect(state).toEqual([{ ...cell, level: "read" }]);
  });

  it("rolls back only the failed cell and reports why", async () => {
    const other = { app_key: "gmail", project_id: "bot-b", personal: false };
    let state: BotAppGrant[] = [{ ...cell, level: "asks_first" }];
    const result = await applyCellChange({
      grants: state, cell, level: "no_access",
      setGrants: (update) => { state = update(state); },
      save: async () => {
        state = withCellLevel(state, other, "read"); // another change landed meanwhile
        throw new Error("Only Space owners and admins can change this");
      },
    });
    expect(result).toEqual({ ok: false, error: "Couldn't change access: Only Space owners and admins can change this" });
    expect(cellLevel(state, cell)).toBe("asks_first");
    expect(cellLevel(state, other)).toBe("read");
  });
});
