// D02.W4 / D02.M2.9: a sub-space manager may assign any sub-space member role except `owner`.
// `owner` on a sub-space requires the caller to be the root Space owner.
export function canAssignSubspaceMemberRole(role: string, callerRootRole: string): boolean {
  return role !== "owner" || callerRootRole === "owner";
}
