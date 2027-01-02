/** D05.M4.6: where a run's search across chats starts, and whether it may reach past that one chat.
 *  A helper starts from the chat it works for, not from its own hidden one. It stays inside that chat when others can
 *  read it, and when a schedule fired the work: its answer would put the person's private chats where nobody asked
 *  for them. An unreadable chat counts as shared. */
export async function helperSearchScope(run: {
  parent: unknown; sharedChat: boolean; scheduled: boolean; isShared: (sessionId: string) => Promise<boolean>;
}): Promise<{ parentSessionId?: string; searchThisChatOnly?: true }> {
  const parent = typeof run.parent === "string" && run.parent.trim() && run.parent.length <= 256 ? run.parent : undefined;
  const alone = run.sharedChat || run.scheduled || (parent !== undefined && await run.isShared(parent));
  return { ...(parent ? { parentSessionId: parent } : {}), ...(alone ? { searchThisChatOnly: true as const } : {}) };
}
