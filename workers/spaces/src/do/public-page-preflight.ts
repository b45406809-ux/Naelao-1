// D15-09: publish preflight scan for public pages. Pure and bounded: it reads the page HTML and
// reports rule-level findings. It never returns the matched text, so a finding cannot leak a
// secret back to the reviewer or into logs.

export type PreflightCategory = "secret" | "pii" | "external_resource" | "off_site_form";
export type PreflightSeverity = "block" | "warn";

export interface PreflightFinding {
  rule: string;
  category: PreflightCategory;
  severity: PreflightSeverity;
  offset: number;
}

export interface PreflightResult {
  status: "clear" | "warn" | "blocked";
  findings: PreflightFinding[];
  scannedBytes: number;
}

export interface PreflightOptions {
  /** Hostnames the owner serves from; forms and resources on these hosts are on-site. */
  ownOrigins?: readonly string[];
  /** Template builders can make warnings blocking. */
  warningsBlocking?: boolean;
}

const SECRET_RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { rule: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { rule: "openai-style-key", pattern: /\bsk-[A-Za-z0-9_-]{32,}\b/g },
  { rule: "stripe-key", pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g },
  { rule: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { rule: "slack-token", pattern: /\bxox[abprs]-[0-9A-Za-z-]{10,}\b/g },
  { rule: "private-key", pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { rule: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi },
  { rule: "secret-assignment", pattern: /\b(?:api[_-]?key|apikey|secret|password|passwd|access[_-]?key|token)["']?\s*[:=]\s*["']?[^\s"'<>&;]{8,}/gi },
];

const RESERVED_DOMAINS = /(?:^|\.)example\.(?:com|net|org|invalid)$/i;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function hostOf(url: string): string | null {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try { return new URL(trimmed).hostname.toLowerCase(); } catch { return null; }
  }
  if (trimmed.startsWith("//")) {
    try { return new URL(`https:${trimmed}`).hostname.toLowerCase(); } catch { return null; }
  }
  return null;
}

function isOffSite(url: string, ownOrigins: readonly string[]): boolean {
  const host = hostOf(url);
  if (host === null) return false;
  return !ownOrigins.some(origin => origin.toLowerCase() === host);
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

export function scanPublicPagePreflight(html: string, options: PreflightOptions = {}): PreflightResult {
  const ownOrigins = options.ownOrigins ?? [];
  const findings: PreflightFinding[] = [];
  const scannedBytes = new TextEncoder().encode(html).byteLength;

  for (const { rule, pattern } of SECRET_RULES) {
    for (const match of html.matchAll(pattern)) {
      findings.push({ rule, category: "secret", severity: "block", offset: match.index ?? 0 });
    }
  }

  for (const match of html.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
    if (!RESERVED_DOMAINS.test(match[1]!)) findings.push({ rule: "pii-email", category: "pii", severity: "warn", offset: match.index ?? 0 });
  }
  for (const match of html.matchAll(/\+\d{8,15}\b/g)) {
    findings.push({ rule: "pii-phone", category: "pii", severity: "warn", offset: match.index ?? 0 });
  }
  for (const match of html.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
    const digits = match[0].replace(/[ -]/g, "");
    if (digits.length >= 13 && luhnValid(digits)) findings.push({ rule: "pii-card", category: "pii", severity: "warn", offset: match.index ?? 0 });
  }
  for (const match of html.matchAll(/\b\d{3}-\d{2}-\d{4}\b/g)) {
    findings.push({ rule: "pii-ssn", category: "pii", severity: "warn", offset: match.index ?? 0 });
  }

  for (const match of html.matchAll(/<(iframe|script|img|link|source|embed|object)\b[^>]*>/gi)) {
    const tag = match[0];
    const resource = attribute(tag, "src") ?? attribute(tag, "href") ?? attribute(tag, "data");
    if (resource === null || !isOffSite(resource, ownOrigins)) continue;
    if (/^link$/i.test(match[1]!) && !/\brel\s*=\s*["']?(?:stylesheet|preload|icon)/i.test(tag)) continue;
    findings.push({ rule: "external-resource", category: "external_resource", severity: "warn", offset: match.index ?? 0 });
  }

  for (const match of html.matchAll(/<form\b[^>]*>/gi)) {
    const action = attribute(match[0], "action");
    if (action !== null && isOffSite(action, ownOrigins)) {
      findings.push({ rule: "off-site-form", category: "off_site_form", severity: "warn", offset: match.index ?? 0 });
    }
  }

  const blocked = findings.some(finding => finding.severity === "block") || (options.warningsBlocking === true && findings.length > 0);
  const status: PreflightResult["status"] = blocked ? "blocked" : findings.length ? "warn" : "clear";
  return { status, findings, scannedBytes };
}
