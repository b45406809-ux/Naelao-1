/**
 * What the owner hears on a voice call (spec D13.M3.1): a short spoken form of the answer. The full
 * answer is already in the chat, so it is shortened rather than read out, unless they ask for all of it.
 */
export const SPOKEN_WORD_LIMIT = 60;
const ASKED_FOR_ALL = /\b(read (it|that|this|me|the)\b.*\b(all|whole|full)|read (it |that |this )?(all )?out|in full|the (whole|full) (thing|answer|list)|in detail)\b/i;

/** Markdown read aloud sounds like noise: keep the words. */
function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " (code is in your chat) ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function spokenReply(answer: string, asked = ""): string {
  const text = plain(answer);
  const words = text.split(" ");
  if (words.length <= SPOKEN_WORD_LIMIT || ASKED_FOR_ALL.test(asked)) return text;
  const kept = words.slice(0, SPOKEN_WORD_LIMIT).join(" ");
  // End on a whole sentence when one finishes late enough to still say something.
  const end = Math.max(kept.lastIndexOf(". "), kept.lastIndexOf("! "), kept.lastIndexOf("? "), /[.!?]$/.test(kept) ? kept.length - 1 : -1);
  return `${end > kept.length / 3 ? kept.slice(0, end + 1) : `${kept}.`} The rest is in your chat.`;
}

/** Say something short when the answer takes a while, so the call is not silent (spec D13.M3.1). */
export async function withFiller<T>(work: Promise<T>, say: () => Promise<unknown>, afterMs = 1_500): Promise<T> {
  let spoken: Promise<unknown> | undefined;
  const timer = setTimeout(() => { spoken = say().catch(() => {}); }, afterMs);
  try {
    return await work;
  } finally {
    clearTimeout(timer);
    await spoken;
  }
}
