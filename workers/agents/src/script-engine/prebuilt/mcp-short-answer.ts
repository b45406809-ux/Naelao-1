/** A lookup repeated many times is after a little from each answer. Whole app answers (mail bodies, headers) filled
 *  the output, the model got a cut-off preview, and the bot dug through the saved file. A repeated lookup therefore
 *  answers short, says what was left out, and gives everything again with `full: true`. */
const LONGEST_TEXT = 80, MOST_ITEMS = 3, DEEPEST = 3;

export const HOW_TO_GET_ALL = 'add "full": true to the mcp.call to get everything';

interface Left { fields: Set<string>; cut: boolean }

function short(value: unknown, depth: number, inList: boolean, key: string, left: Left): unknown {
  if (typeof value === "string") {
    if (value.length <= LONGEST_TEXT) return value;
    left.cut = true;
    return `${value.slice(0, LONGEST_TEXT)}… (${value.length - LONGEST_TEXT} more characters)`;
  }
  if (!value || typeof value !== "object") return value;
  // Inside a listed item, or far down, a nested value is detail: headers, parts, attachments.
  // A list of plain values (labels, addresses) is small and often what tells items apart, so it stays.
  const plain = Array.isArray(value) && value.every((item) => !item || typeof item !== "object");
  if (depth >= DEEPEST && !plain) {
    left.fields.add(key);
    return undefined;
  }
  if (Array.isArray(value)) {
    const shown = value.slice(0, MOST_ITEMS).map((item) => short(item, depth + 1, true, key, left));
    if (value.length <= MOST_ITEMS) return shown;
    left.cut = true;
    return [...shown, `… ${value.length - MOST_ITEMS} more`];
  }
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, short(item, depth + 1, inList, name, left)]));
}

/** The answers cut down, and one note for all of them, or no note when nothing had to go. */
export function shortAnswers(answers: unknown[]): { answers: unknown[]; shortened?: string } {
  const left: Left = { fields: new Set(), cut: false };
  const cut = answers.map((answer) => short(answer, 0, false, "answer", left));
  if (!left.cut && !left.fields.size) return { answers };
  const gone = left.fields.size ? `left out: ${[...left.fields].slice(0, 12).join(", ")}; ` : "";
  return { answers: cut, shortened: `${gone}${left.cut ? "long text and lists are cut; " : ""}${HOW_TO_GET_ALL}` };
}

/** `mcp.call`'s `{ result }`, short. */
export function shortCall(value: unknown): unknown {
  if (!value || typeof value !== "object" || !("result" in value)) return value;
  const { answers, shortened } = shortAnswers([(value as { result: unknown }).result]);
  return shortened ? { shortened, result: answers[0] } : value;
}
