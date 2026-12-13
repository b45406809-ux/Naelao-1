// Pure helpers for the staging browser signup driver (master spec 4.2).
// No network, no browser: everything here is unit-tested locally (T0).
import { randomBytes } from "node:crypto";

export const QA_ADDRESS_DOMAIN = "example.com";
export const QA_FALLBACK_DOMAIN = "example.invalid";

const SUITE_PATTERN = /^[a-z0-9-]{1,32}$/;

/** `qa+<suite>-<UTC timestamp>-<n>@<domain>`; timestamp is compact, UTC, no separators. */
export function qaAddress({ suite, when = new Date(), n = 1, domain = QA_ADDRESS_DOMAIN }) {
  if (!SUITE_PATTERN.test(suite)) throw new Error("suite must be 1-32 chars of a-z, 0-9, hyphen");
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error("n must be an integer 1-999");
  if (domain !== QA_ADDRESS_DOMAIN && domain !== QA_FALLBACK_DOMAIN) throw new Error("domain not approved for QA accounts");
  const ts = when.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return `qa+${suite}-${ts}-${n}@${domain}`;
}

/** Strong random password: 24 chars from an unambiguous alphabet, at least one of each class. */
export function qaPassword(bytes = randomBytes(48)) {
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const upper = "ABCDEFGHJKMNPQRSTUVWXYZ";
  const digit = "23456789";
  const symbol = "!#%+=?@";
  const all = lower + upper + digit + symbol;
  const pick = (alphabet, i) => alphabet[bytes[i] % alphabet.length];
  const chars = [pick(lower, 0), pick(upper, 1), pick(digit, 2), pick(symbol, 3)];
  for (let i = 4; i < 24; i++) chars.push(pick(all, i));
  // Deterministic shuffle from the same random bytes (Fisher-Yates driven by bytes[24..47]).
  for (let i = chars.length - 1; i > 0; i--) {
    const j = bytes[24 + (i % 24)] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

const SECRET_KEYS = /(password|secret|token|cookie|authorization|storagestate)/i;

/** Redacts values for any key that looks like a secret; leaves everything else intact. */
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) =>
      [k, SECRET_KEYS.test(k) ? "[redacted]" : redact(v)]));
  }
  if (typeof value === "string" && /(password|passwd|secret)=[^\s&]+/i.test(value)) {
    return value.replace(/((?:password|passwd|secret)=)[^\s&]+/gi, "$1[redacted]");
  }
  return value;
}

/** Renders one `.env.qa-accounts` block. Values are written only to the gitignored file. */
export function envBlock(index, { email, password, accountId }) {
  return [
    `QA_ACCOUNT_${index}_EMAIL=${email}`,
    `QA_ACCOUNT_${index}_PASSWORD=${password}`,
    `QA_ACCOUNT_${index}_ID=${accountId ?? ""}`,
    "",
  ].join("\n");
}
