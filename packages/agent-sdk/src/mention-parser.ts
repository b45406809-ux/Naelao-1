// D04.M3.4 shared mention parser: the server decides which bots run (spaces message route), and the client
// uses the same function only for hints. Handles are NFC-normalised and case-insensitive; Unicode letters,
// digits and combining marks are part of a handle. Handles are unique per group: an ambiguous handle matches
// nothing (fail closed). At most MAX_GROUP_MENTION_DISPATCH bots run per message, in mention order.

export const MAX_GROUP_MENTION_DISPATCH = 5;

export interface MentionableBot {
  botId: string;
  handle: string;
}

export interface MentionResolution {
  /** Bots to run, in mention order, each at most once. */
  dispatch: string[];
  /** Mentioned bots beyond the per-message limit, reported to the sender instead of run. */
  notCalled: Array<{ botId: string; handle: string; reason: "limit" }>;
}

/** Handle comparison key: NFC then lower case. */
export function normalizeMentionHandle(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

// An `@` that starts a token (not inside an address such as a@b.example) followed by a handle: letters, digits,
// marks or underscore, optionally joined by single `.`, `-` or `_` characters, never ending in a separator.
const MENTION_TOKEN = /(?<![\p{L}\p{N}\p{M}_@])@([\p{L}\p{N}\p{M}_](?:[\p{L}\p{N}\p{M}_.-]*[\p{L}\p{N}\p{M}_])?)/gu;

/** Every mention handle in `text`, normalised, in order of appearance (repeats kept). */
export function extractMentionHandles(text: string): string[] {
  const handles: string[] = [];
  for (const match of text.normalize("NFC").matchAll(MENTION_TOKEN)) {
    handles.push(normalizeMentionHandle(match[1] ?? ""));
  }
  return handles;
}

/** Resolve the mentions in `text` against the bots of one group. */
export function resolveGroupMentions(text: string, bots: readonly MentionableBot[]): MentionResolution {
  const byHandle = new Map<string, string | null>();
  for (const bot of bots) {
    const key = normalizeMentionHandle(bot.handle);
    // A handle used by two bots in one group matches neither (ambiguous, fail closed).
    byHandle.set(key, byHandle.has(key) ? null : bot.botId);
  }
  const dispatch: string[] = [];
  const notCalled: MentionResolution["notCalled"] = [];
  const seen = new Set<string>();
  for (const handle of extractMentionHandles(text)) {
    const botId = byHandle.get(handle);
    if (!botId || seen.has(botId)) continue;
    seen.add(botId);
    if (dispatch.length < MAX_GROUP_MENTION_DISPATCH) dispatch.push(botId);
    else notCalled.push({ botId, handle, reason: "limit" });
  }
  return { dispatch, notCalled };
}
