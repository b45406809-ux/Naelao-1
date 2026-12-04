/** Public route helpers for project-backed bots; internally, project = bot. */
function querySuffix(query?: Record<string, string | number | boolean | null | undefined>): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

export function botHref(spaceSlug: string, botId: string, query?: Record<string, string | number | boolean | null | undefined>): string {
  return `/p/${encodeURIComponent(spaceSlug)}/bots/${encodeURIComponent(botId)}${querySuffix(query)}`;
}

export function botChatHref(
  spaceSlug: string,
  botId: string,
  chatId: string,
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  const path = `${botHref(spaceSlug, botId)}/chats/${encodeURIComponent(chatId)}`;
  return `${path}${querySuffix(query)}`;
}
