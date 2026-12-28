/**
 * Sender authentication verdicts from the receiving MTA's Authentication-Results header
 * (RFC 8601). Spec D12b.M1.2: store spf/dkim/dmarc verdicts; unverified mail never escalates
 * a sender to a trusted customer identity.
 */

export type AuthResult = "pass" | "fail" | "softfail" | "neutral" | "none" | "temperror" | "permerror" | "policy" | "unknown";

export interface AuthVerdicts {
  spf: AuthResult;
  dkim: AuthResult;
  dmarc: AuthResult;
}

/** The receiver's name on the header Cloudflare Email Routing adds (seen on staging mail, 2026-12-28). */
export const CLOUDFLARE_AUTHSERV_ID = "mx.cloudflare.net";

export interface MailHeaderLike {
  key: string;
  value: string;
}

const KNOWN: ReadonlySet<string> = new Set<AuthResult>(["pass", "fail", "softfail", "neutral", "none", "temperror", "permerror", "policy"]);
const METHODS = ["spf", "dkim", "dmarc"] as const;

/** Remove RFC 5322 comments "(...)", which may contain ';' and '='. */
function stripComments(value: string): string {
  let depth = 0;
  let out = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * Parse the receiver's own verdicts. Only the FIRST (topmost) Authentication-Results header is
 * read: the receiving MTA prepends its header, so any copy lower down was supplied by the sender.
 * When `trustedAuthServId` is given, a header from any other authserv-id yields no verdicts.
 */
export function parseAuthenticationResults(
  headers: MailHeaderLike[],
  options: { trustedAuthServId?: string } = {},
): AuthVerdicts {
  const verdicts: AuthVerdicts = { spf: "none", dkim: "none", dmarc: "none" };
  const top = headers.find((header) => header.key.trim().toLowerCase() === "authentication-results");
  if (!top) return verdicts;
  const segments = stripComments(top.value).split(";").map((segment) => segment.trim());
  const authServId = (segments[0] ?? "").split(/\s+/)[0]!.toLowerCase();
  if (options.trustedAuthServId && authServId !== options.trustedAuthServId.trim().toLowerCase()) return verdicts;
  for (const segment of segments.slice(1)) {
    const match = /^([a-z]+)\s*=\s*([a-z]+)/i.exec(segment);
    if (!match) continue;
    const method = match[1]!.toLowerCase() as (typeof METHODS)[number];
    if (!(METHODS as readonly string[]).includes(method)) continue;
    const result = match[2]!.toLowerCase();
    verdicts[method] = KNOWN.has(result) ? (result as AuthResult) : "unknown";
  }
  return verdicts;
}

/** Ruling: a sender is verified only when DMARC passes (aligned SPF or DKIM). Cost if wrong: a
 * legitimate sender without DMARC is shown as unverified, which only restricts escalation. */
export function senderVerified(verdicts: AuthVerdicts): boolean {
  return verdicts.dmarc === "pass";
}
