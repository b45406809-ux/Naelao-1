/**
 * Whose view of other chats a run has (P28.05: a Bot never has more than its person). The person who asked; for a
 * schedule, whoever made it. A run with neither reads as nobody: a name no member has, so private chats stay closed.
 */
export function chatReader(env: { userId?: string | undefined; chatReaderUserId?: string | undefined }): string {
  return env.userId || env.chatReaderUserId || "_nobody";
}
