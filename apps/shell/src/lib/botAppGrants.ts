// Pure state for Connected apps → "Who can touch what". Kept out of the page so the cell level,
// edit rights and optimistic update/rollback are unit-tested without rendering.
import type { BotAppGrant, BotAppGrantLevel } from "@/lib/api";

export const GRANT_LEVEL_ORDER: BotAppGrantLevel[] = ["read_write", "read", "asks_first", "no_access"];

export const GRANT_LEVEL_LABEL: Record<BotAppGrantLevel, string> = {
  read_write: "Read & write",
  read: "Read",
  asks_first: "Asks first",
  no_access: "No access",
};

export const GRANT_LEVEL_HINT: Record<BotAppGrantLevel, string> = {
  read_write: "Can read and make changes",
  read: "Can look things up, never changes anything",
  asks_first: "Asks you before every action",
  no_access: "Can't see or use this app",
};

export const DEFAULT_GRANT_LEVEL: BotAppGrantLevel = "read_write";

function sameCell(a: { app_key: string; project_id: string; personal: boolean }, b: { app_key: string; project_id: string; personal: boolean }) {
  return a.app_key === b.app_key && a.project_id === b.project_id && a.personal === b.personal;
}

/** The level a cell shows: its stored grant, or today's default when there is none. */
export function cellLevel(grants: readonly BotAppGrant[], cell: { app_key: string; project_id: string; personal: boolean }): BotAppGrantLevel {
  return grants.find((grant) => sameCell(grant, cell))?.level ?? DEFAULT_GRANT_LEVEL;
}

/** The grant list after one cell changes. read_write removes the row, matching the server. */
export function withCellLevel(
  grants: readonly BotAppGrant[],
  cell: { app_key: string; project_id: string; personal: boolean },
  level: BotAppGrantLevel,
): BotAppGrant[] {
  const rest = grants.filter((grant) => !sameCell(grant, cell));
  return level === DEFAULT_GRANT_LEVEL ? rest : [...rest, { ...cell, level }];
}

/** Whether this viewer may change a cell: business needs owner/admin, personal is their own. */
export function canEditCell(rights: { can_edit_business: boolean; can_edit_personal: boolean } | null, personal: boolean): boolean {
  if (!rights) return false;
  return personal ? rights.can_edit_personal : rights.can_edit_business;
}

/**
 * Apply one change optimistically: show the new level at once, then keep it on success or put that
 * cell's previous level back on failure (other cells changed meanwhile are left alone), returning
 * a message for the person.
 */
export async function applyCellChange(input: {
  grants: readonly BotAppGrant[];
  cell: { app_key: string; project_id: string; personal: boolean };
  level: BotAppGrantLevel;
  setGrants: (update: (current: BotAppGrant[]) => BotAppGrant[]) => void;
  save: () => Promise<unknown>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const previousLevel = cellLevel(input.grants, input.cell);
  input.setGrants((current) => withCellLevel(current, input.cell, input.level));
  try {
    await input.save();
    return { ok: true };
  } catch (error) {
    input.setGrants((current) => withCellLevel(current, input.cell, previousLevel));
    const message = error instanceof Error && error.message ? error.message : "";
    return { ok: false, error: message ? `Couldn't change access: ${message}` : "Couldn't change access. Try again." };
  }
}
