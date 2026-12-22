// D14-04 / D14-05: what a shell command may send out, judged from its text before it runs.
// Spec: docs/specs/naelao-master-spec.md D14.M3.2 and D14.M3.3.
import { checkExfilTaint, type TaintSource } from "@naelao/security";

const NETWORK_WORD = /(?:^|[\s;&|()`])(?:curl|fetch-md|wget)(?=\s)/;
const LITERAL_URL = /https?:\/\/[^\s"'<>|;)\\]+/gi;
/** The quoted or bare word that starts with a URL, so `$(…)` inside it stays visible. */
const URL_WORD = /"(https?:\/\/[^"]*)"|(https?:\/\/(?:\$\([^)]*\)|`[^`]*`|[^\s"'<>|;])+)/gi;
/** Most recent source text indexed by the taint check, under its own fail-closed bound. */
const MAX_SOURCE_CHARS = 400_000;

/** Hosts written out in the command. An approval of the command covers exactly these. */
export function literalHosts(command: string): string[] {
  const hosts = new Set<string>();
  for (const [raw] of command.matchAll(LITERAL_URL)) {
    try {
      const url = new URL(raw);
      if (!url.hostname.includes("$")) hosts.add(url.hostname.toLowerCase());
    } catch { /* not a URL the egress layer would send */ }
  }
  return [...hosts];
}

/** Newest first up to the bound, so a long run keeps checking against what it last read. */
export function boundedSources(sources: readonly TaintSource[]): TaintSource[] {
  const kept: TaintSource[] = [];
  let left = MAX_SOURCE_CHARS;
  for (let i = sources.length - 1; i >= 0 && left > 0; i--) {
    const text = sources[i]!.text.slice(-left);
    left -= text.length;
    kept.push({ label: sources[i]!.label, text });
  }
  return kept;
}

/**
 * True when a network command's address carries private text to a host the Space has not allowed, or builds part of
 * the address at run time where nothing can check it. An address that already stands whole in a source was not built
 * by the model (the person or a page gave it), so it is not asked about.
 */
export function commandCarriesPrivateText(command: string, sources: readonly TaintSource[], allowedHosts: readonly string[]): boolean {
  if (!NETWORK_WORD.test(command)) return false;
  let bounded: TaintSource[] | undefined;
  for (const match of command.matchAll(URL_WORD)) {
    const url = (match[1] ?? match[2])!;
    const query = url.indexOf("?");
    if (/\$\(|`/.test(url) || (query >= 0 && url.slice(query).includes("$"))) return true;
    if (sources.some((source) => source.text.includes(url))) continue;
    bounded ??= boundedSources(sources);
    if (checkExfilTaint(url, bounded, { allowedHosts }).tainted) return true;
  }
  return false;
}
