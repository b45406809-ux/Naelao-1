/**
 * Who may use a signed-in app account. One rule, used by the MCP hub (which enforces it) and the agents worker.
 * `privateUserId` is set only for a run that person started in a chat only they can see, or their own schedule.
 */
export interface ConnectionAccessInput {
  /** A person's sign-in (Composio, Pipedream, OAuth). Other connections are not anyone's account. */
  signIn: boolean;
  shared: boolean;
  /** Who connected it; null when it was connected before this was recorded. */
  ownerId: string | null;
  privateUserId: string;
  /** The Space's members, with their roles. */
  members: ReadonlyArray<{ userId: string; role: string }>;
}

export function canUseConnection(input: ConnectionAccessInput): boolean {
  if (!input.signIn) return true;
  const { ownerId, members, privateUserId } = input;
  // Whoever left takes their account with them, shared or not.
  if (ownerId && !members.some((member) => member.userId === ownerId)) return false;
  // Alone in the Space there is nobody to hide it from, so channels and schedules work as before.
  if (input.shared || members.length <= 1) return true;
  if (!privateUserId) return false;
  if (ownerId) return privateUserId === ownerId;
  return members.some((member) => member.userId === privateUserId && (member.role === "owner" || member.role === "admin"));
}

export function isSignInConnection(row: { connector_provider?: string | null; auth_type?: string | null }): boolean {
  return row.connector_provider === "composio" || row.connector_provider === "pipedream" || row.auth_type === "oauth2";
}
