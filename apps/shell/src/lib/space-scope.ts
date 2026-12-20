/** The Space a Discover loader may scope to: the active Space when the user is a member of it, else
 *  null. Null means "do not call Space-scoped endpoints yet" (the member list has not loaded), or the
 *  user has no membership of the active Space (a new account on the product root: 403 otherwise). */
export function memberScopedSpaceId(activeSpaceId: string, memberSpaceIds: readonly string[] | null): string | null {
  if (!memberSpaceIds) return null;
  return memberSpaceIds.includes(activeSpaceId) ? activeSpaceId : null;
}
