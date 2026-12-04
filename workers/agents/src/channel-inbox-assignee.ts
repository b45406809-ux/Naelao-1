/** Space-member roles allowed to receive a customer-inbox assignment. A role is not a data grant. */
export function canAssignChannelInboxTo(role: unknown): boolean {
  return role === "owner" || role === "admin" || role === "member";
}
