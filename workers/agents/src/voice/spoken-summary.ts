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

const SLOW = Symbol("slow");

/**
 * The reply handed to the voice pipeline (spec D13.M3.1). The pipeline speaks a stream sentence by sentence,
 * so the first one is heard while the rest is still being synthesized. If the answer takes a while, a filler
 * goes first in the same stream. It must not use `speak()`: that starts a new pipeline and cancels this turn.
 */
export async function spokenStream(work: Promise<string>, afterMs = 1_500): Promise<string | AsyncIterable<string>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const first = await Promise.race([work, new Promise<typeof SLOW>((resolve) => { timer = setTimeout(() => resolve(SLOW), afterMs); })])
    .finally(() => { if (timer !== null) clearTimeout(timer); });
  // A single short sentence has nothing to split.
  if (first !== SLOW && !/[.!?]\s/.test(first)) return first;
  if (first !== SLOW) return (async function* () { yield first; })();
  work.catch(() => {}); // Reported when the stream is read.
  return (async function* () {
    yield "Let me check that. ";
    yield await work;
  })();
}
