/**
 * New-content extraction for inbound replies (spec D12b.M1.7). Removes quoted history, signature
 * blocks and mobile footers so the model reads only what the sender wrote now. The full raw
 * message stays in R2; this is a view, never a storage transform.
 */

/** A line that starts quoted history or a footer on its own. */
const CUT_PATTERNS: RegExp[] = [
  /^-{2,}\s*(original message|reply message|ursprüngliche nachricht|oprindelig meddelelse|original-nachricht|message d['’]origine)\s*-{2,}/i,
  /^-- ?$/,
  /^-{2,}.{0,100}\bwrote\b.{0,10}-{2,}$/i,
  /^_{20,}\s*$/,
  /^sent from (my |samsung )/i,
  /^get outlook for /i,
];

/** A forwarded message is content the sender chose to pass on, not history. */
const FORWARDED = /^-{2,}\s*(forwarded message|weitergeleitete nachricht|message transféré)\s*-{2,}/i;

/** The words a mail program puts in "On <date>, <person> wrote:", by language. */
const WROTE = /(\bwrote|\bsent|\bschrieb|\ba écrit|\bschreef|\bskrev|\bescribió|\bescreveu|\bha scritto|\bpisze|\bnapisał(\(a\))?|\bнаписала?(\(а\))?|\bпишет|\bviết)\b[^:：]{0,120}[:：]\s*$/i;
const ATTRIBUTION_START = /^(on|am|le|op|den|el|em|il|w dniu|dnia|vào)\b/i;
/** A date and an address ending in a colon: "2014-10-17 11:28 GMT+03:00 Name <a@b.c>:". */
const DATED_ADDRESS = /(\d{1,4}[-./]\d{1,2}[-./]\d{1,4}|\d{1,2}:\d{2}|\b(19|20)\d{2}\b).*(<[^>@\s]+@[^>\s]+>|[\w.+-]+@[\w-]+\.\w+).*[:：>]\s*$/;

/** Outlook-style header block, in the languages it is sent in. */
const HEADER_FROM = /^(from|von|de|från|fra|van|od|da|từ|发件人|寄件者)\s?[:：]/i;
const HEADER_OTHER = /^(sent|date|to|subject|gesendet|datum|an|betreff|envoyé|à|objet|skickat|till|ämne|sendt|til|emne|verzonden|aan|onderwerp|wysłano|data|do|temat|enviado|fecha|para|asunto|ngày|đến|tiêu đề|发送时间|收件人)\s?[:：]/i;

/** Mail clients bold the field names, which arrives as *From:* in plain text. */
const bare = (line: string) => line.trim().replace(/^\*+|\*+(?=\s|:|：|$)/g, "").replace(/\*(?=[:：])|(?<=[:：])\*/g, "");

/** The number of lines an attribution or header block takes at `index`, or 0 if none starts there. */
function historyStart(lines: string[], index: number): number {
  const first = bare(lines[index]!);
  if (!first) return 0;
  if (HEADER_FROM.test(first)) {
    const after = lines.slice(index + 1, index + 6).map(bare);
    if (after.some((line) => HEADER_OTHER.test(line))) return 1;
  }
  // Some clients put the date first.
  if (/^(date|sent|datum)\s?[:：].*\d/i.test(first) && lines.slice(index + 1, index + 4).some((line) => /^(from|to)\s?[:：]/i.test(bare(line)))) return 1;
  // An attribution may be wrapped over a few lines, but only a line that opens one can be its first: otherwise the
  // sender's own last sentence would be read as part of the heading under it.
  const opens = ATTRIBUTION_START.test(first) || /\d{1,4}[-./:]\d|\b(19|20)\d\d\b|@/.test(first);
  let joined = first;
  for (let span = 1; span <= (opens ? 6 : 1); span += 1) {
    if (WROTE.test(joined) && (ATTRIBUTION_START.test(first) || /@|\d/.test(joined))) return span;
    if (DATED_ADDRESS.test(joined) && /[:：]\s*$/.test(joined)) return span;
    // Without a colon, a date and an address count only with a ">" quote right under them.
    if (opens && /\d/.test(joined) && /<[^>]*@[^>]*>$/.test(joined)
      && /^>(?!\s*wrote:)/.test(lines.slice(index + span).find((other) => other.trim())?.trim() ?? "")) return span;
    const next = lines[index + span];
    if (next === undefined || /^\s*>(?!\s*wrote:)/.test(next)) break;
    joined = `${joined} ${bare(next)}`.trim();
  }
  return 0;
}

export function stripQuotedText(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^\s*>/.test(line)) continue;
    // A long link broken by the sender's program leaves one unmarked piece in the middle of a quote.
    if (/^\S+$/.test(line.trim()) && /^\s*>/.test(lines[index - 1] ?? "") && /^\s*>/.test(lines[index + 1] ?? "")) continue;
    if (FORWARDED.test(line.trim())) { kept.push(...lines.slice(index)); break; }
    if (CUT_PATTERNS.some((pattern) => pattern.test(line.trim()))) break;
    // The same attribution can share a line with the reply: "Thanks On Mar 8 … wrote:".
    const shared = line.match(/^(.*?\S)\s*(?:-{2,}\s*)?\bOn [^\n]{0,80}\d[^\n]{0,160}\bwrote:\s*$/);
    if (shared) { kept.push(shared[1]!.replace(/-+$/, "")); break; }
    const span = historyStart(lines, index);
    if (span) {
      // "On … wrote:" above a ">" quote may be answered underneath, so only the heading goes.
      const next = lines.slice(index + span).find((other) => other.trim());
      if (next !== undefined && /^\s*>/.test(next)) { index += span - 1; continue; }
      break;
    }
    kept.push(line);
  }
  return kept.join("\n").replace(/^\s*\n/, "").replace(/\s+$/u, "");
}
