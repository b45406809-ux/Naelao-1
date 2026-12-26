/**
 * Deterministic relevance gate for structured project facts.
 *
 * Facts are durable cross-thread truth, so a high trust score alone must not make
 * an unrelated fact visible to a new thread. We score coverage of meaningful query
 * terms and keep the threshold at the same 0.80 boundary used by semantic memory.
 */
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "be", "by", "for", "from", "how", "i", "in", "is",
  "it", "of", "on", "or", "that", "the", "this", "to", "was", "what", "when", "where",
  "which", "who", "why", "with", "you",
]);

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const WORD_RUN = /[\p{L}\p{N}\p{M}]+/gu;

/**
 * Unicode-aware memory tokens shared by every recall surface.
 *
 * NFKC-normalises and lowercases the text, keeps letters, numbers and combining marks (so Hindi
 * matras and Arabic harakat stay inside their word), and splits CJK runs into character bigrams
 * because those scripts have no spaces. English stop words are removed; other languages keep
 * their function words, which is cheap for IDF-style scoring and avoids guessing a language.
 */
export function memoryTokens(value: string): string[] {
  const normalized = value.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  for (const match of normalized.matchAll(WORD_RUN)) {
    const word = match[0];
    if (CJK_CHARACTER.test(word)) {
      const chars = [...word];
      if (chars.length === 1) tokens.push(word);
      for (let index = 0; index + 1 < chars.length; index += 1) tokens.push(`${chars[index]}${chars[index + 1]}`);
      continue;
    }
    const isAscii = /^[\x00-\x7f]+$/.test(word);
    if (isAscii ? word.length > 2 && !STOP_WORDS.has(word) : [...word].length >= 2) tokens.push(word);
  }
  return [...new Set(tokens)];
}

export function meaningfulFactTokens(value: string): string[] {
  return memoryTokens(value);
}

/** Words that ask for something without saying what: left in, they outvote the words that do. */
const REQUEST_WORDS = new Set([
  "about", "again", "also", "any", "can", "check", "could", "did", "does", "had", "has", "have", "just", "know",
  "many", "much", "now", "our", "called", "name", "named", "use", "day", "please", "remind", "some", "tell", "their", "today", "was", "were", "will", "would", "your",
]);

/** "closes" and "close", "services" and "service" are one word when matching a question to a fact. */
const singular = (token: string): string => /^[a-z]{3,}[^s]s$/.test(token) ? token.slice(0, -1) : token;

/** The words of a question that have to be found in a fact. A question made only of request words keeps them. */
export function askedFactTokens(query: string): string[] {
  const tokens = meaningfulFactTokens(query);
  const asked = tokens.filter((token) => !REQUEST_WORDS.has(token));
  return [...new Set((asked.length ? asked : tokens).map(singular))];
}

export function projectFactRelevance(query: string, fact: string): number {
  const queryTokens = askedFactTokens(query);
  if (queryTokens.length === 0) return 0;
  const normalizedFact = fact.toLowerCase();
  const normalizedQuery = query.toLowerCase().trim();
  if (normalizedQuery.length > 2 && normalizedFact.includes(normalizedQuery)) return 1;
  const factTokens = new Set(meaningfulFactTokens(fact).map(singular));
  const matched = queryTokens.reduce((count, token) => count + (factTokens.has(token) ? 1 : 0), 0);
  return matched / queryTokens.length;
}
