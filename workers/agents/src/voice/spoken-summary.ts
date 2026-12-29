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

/** The sentences of a half-written answer that are complete and inside the spoken limit. */
export function finishedSentences(partial: string, asked = ""): string {
  const text = plain(partial);
  const words = text.split(" ");
  const kept = words.length <= SPOKEN_WORD_LIMIT || ASKED_FOR_ALL.test(asked) ? text : words.slice(0, SPOKEN_WORD_LIMIT).join(" ");
  const last = [...kept.matchAll(/[.!?](?= )/g)].at(-1);
  return last ? kept.slice(0, last.index + 1) : "";
}

const SLOW = Symbol("slow");

/**
 * The reply handed to the voice pipeline (spec D13.M3.1). The pipeline speaks a stream sentence by sentence,
 * so sentences go out as the planner writes them and the rest follows when the turn ends. If nothing is ready
 * after a while, a filler goes first in the same stream. It must not use `speak()`: that starts a new pipeline
 * and cancels this turn.
 */
export async function spokenStream(
  work: Promise<string> | ((partial: (answer: string) => void) => Promise<string>),
  asked = "",
  afterMs = 1_500,
): Promise<string | AsyncIterable<string>> {
  const queue: string[] = [];
  let spoken = "", done = false;
  let wake: (() => void) | null = null;
  const onPartial = (partial: string) => {
    const ready = finishedSentences(partial, asked);
    if (ready.length <= spoken.length || !ready.startsWith(spoken)) return;
    queue.push(`${ready.slice(spoken.length).trim()} `);
    spoken = ready;
    wake?.();
  };
  const result = typeof work === "function" ? work(onPartial) : work;
  const finish = () => { done = true; wake?.(); };
  result.then(finish, finish); // A failure is reported where the result is read.
  const next = () => new Promise<void>((resolve) => { if (queue.length || done) resolve(); else wake = resolve; });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const first = await Promise.race([next(), new Promise<typeof SLOW>((resolve) => { timer = setTimeout(() => resolve(SLOW), afterMs); })])
    .finally(() => { if (timer !== null) clearTimeout(timer); });
  if (first !== SLOW && done && !spoken) {
    const reply = await result;
    // A single short sentence has nothing to split.
    return /[.!?]\s/.test(reply) ? (async function* () { yield reply; })() : reply;
  }
  return (async function* () {
    if (first === SLOW) yield "Let me check that. ";
    for (;;) {
      await next();
      if (queue.length) yield queue.shift()!;
      else if (done) break;
    }
    const reply = await result;
    // A final answer that no longer starts with what was said (a failure, a change of course) is said in full.
    const rest = spoken && reply.startsWith(spoken) ? reply.slice(spoken.length).trim() : reply;
    if (rest) yield rest;
  })();
}
