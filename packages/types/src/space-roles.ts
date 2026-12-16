// D02.W7: one rank table for Space roles, shared by the spaces worker (server authority) and the
// shell (UI gating). A role missing here reads as "no access" everywhere, so add roles here only.
export const SPACE_ROLE_RANK = { viewer: 0, member: 1, admin: 2, owner: 3 } as const;

export type SpaceRole = keyof typeof SPACE_ROLE_RANK;

export function spaceRoleAtLeast(role: string | null | undefined, minimum: SpaceRole): boolean {
  if (!role) return false;
  const rank = (SPACE_ROLE_RANK as Record<string, number | undefined>)[role];
  if (rank === undefined) return false;
  return rank >= SPACE_ROLE_RANK[minimum];
}
