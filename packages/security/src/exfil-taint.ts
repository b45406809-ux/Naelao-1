import { normalizeAllowedHosts } from "./egress-policy.js";

/**
 * D14.M3.3 exfiltration taint check. A model-built URL that carries a long run of text copied from a secret, the
 * private workspace or a private chat is an exfiltration channel, so the caller must ask the owner before sending it.
 * This module only decides; the approval gate lives in the worker.
 *
 * Spec: docs/specs/naelao-master-spec.md lines 5539-5544.
 */

/** Spec threshold: a run of at least this many copied characters taints the URL. */
export const MIN_TAINT_LENGTH = 24;

/**
 * Total source text the check will index. Above this the check fails closed (tainted), so an oversized source set
 * never silently disables the check. Bounded to keep the index inside a Worker isolate's memory budget.
 */
export const MAX_TAINT_SOURCE_CHARS = 512 * 1024;

const HASH_MOD = 2_147_483_647;
const HASH_BASE = 131;

export interface TaintSource {
  /** Human-readable origin, returned on a match so the owner sees where the text came from. */
  label: string;
  text: string;
}

export interface ExfilTaintOptions {
  /** Exact hostnames approved for this Space. Matching is exact, never wildcard. */
  allowedHosts?: readonly string[];
}

export interface ExfilTaintResult {
  tainted: boolean;
  /** Label of the source whose text was found in the URL, when tainted. */
  source?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The strings a URL can carry data in: host, path and query, each raw, percent-decoded, and decoded with plus signs
 * read as spaces (form encoding). Fragments are not sent to the server, so they are not scanned.
 */
function carrierStrings(url: URL): string[] {
  const found = new Set<string>();
  // Matching is case-insensitive: the URL parser lowercases hosts, so a case-sensitive match would miss them.
  const add = (value: string) => {
    if (value) found.add(value.toLowerCase());
  };
  add(url.hostname.toLowerCase());
  for (const raw of [url.pathname, url.search]) {
    add(raw);
    add(safeDecode(raw));
    add(safeDecode(raw.replaceAll("+", " ")));
  }
  return [...found];
}

/**
 * Calls visit(hash, start) for every window of MIN_TAINT_LENGTH characters, using a rolling polynomial hash.
 * Stops early and returns true when visit returns true.
 */
function forEachWindow(text: string, visit: (hash: number, start: number) => boolean): boolean {
  const k = MIN_TAINT_LENGTH;
  if (text.length < k) return false;
  let hash = 0;
  for (let i = 0; i < k; i++) hash = (hash * HASH_BASE + text.charCodeAt(i)) % HASH_MOD;
  if (visit(hash, 0)) return true;
  let top = 1;
  for (let i = 1; i < k; i++) top = (top * HASH_BASE) % HASH_MOD;
  for (let i = k; i < text.length; i++) {
    const outgoing = text.charCodeAt(i - k);
    hash = (hash - ((outgoing * top) % HASH_MOD) + HASH_MOD) % HASH_MOD;
    hash = (hash * HASH_BASE + text.charCodeAt(i)) % HASH_MOD;
    if (visit(hash, i - k + 1)) return true;
  }
  return false;
}

/**
 * Returns tainted when a window of MIN_TAINT_LENGTH characters from one source appears verbatim in a URL carrier
 * string, and the host is not allowlisted. Matches are verified character by character, so a hash collision never
 * causes a false positive.
 */
export function checkExfilTaint(
  url: string | URL,
  sources: readonly TaintSource[],
  options: ExfilTaintOptions = {}
): ExfilTaintResult {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : new URL(url.toString());
  } catch {
    // An unparseable URL is never sent; the egress layer rejects it before any socket.
    return { tainted: false };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (normalizeAllowedHosts(options.allowedHosts ?? []).includes(host)) return { tainted: false };
  if (sources.length === 0) return { tainted: false };

  const total = sources.reduce((sum, source) => sum + source.text.length, 0);
  if (total > MAX_TAINT_SOURCE_CHARS) return { tainted: true, source: "oversized-source-set" };

  const carriers = carrierStrings(parsed);
  for (const source of sources) {
    const text = source.text.toLowerCase();
    if (text.length < MIN_TAINT_LENGTH) continue;
    const index = new Map<number, number[]>();
    forEachWindow(text, (hash, start) => {
      const starts = index.get(hash);
      if (starts) starts.push(start);
      else index.set(hash, [start]);
      return false;
    });
    for (const carrier of carriers) {
      const hit = forEachWindow(carrier, (hash, start) => {
        const starts = index.get(hash);
        if (!starts) return false;
        const window = carrier.slice(start, start + MIN_TAINT_LENGTH);
        return starts.some((sourceStart) => text.startsWith(window, sourceStart));
      });
      if (hit) return { tainted: true, source: source.label };
    }
  }
  return { tainted: false };
}
