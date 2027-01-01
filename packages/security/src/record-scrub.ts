/**
 * P30.08: removes secrets from the copy of a run that is SAVED (run records, their log lines).
 * Never pass it anything the run itself will read back: it returns a new value and changes its input
 * in no way. It works by field name, known formats and known values; a secret written as ordinary
 * prose with no such mark cannot be recognised.
 */
import { isLuhnValid } from "./dlp.js";

const HIDDEN = "[secret removed]";
const MAX_DEPTH = 32;

/** Field names, lower-cased with punctuation removed. `tokens`, `code` and `key` are ordinary data. */
const SECRET_FIELD = /(?:password|passwd|passphrase|secret|apikey|privatekey|secretaccesskey|(?:access|refresh|auth|id|bearer|session|bot)token|authorization|cookie)$|^(?:token|pwd|otp|cvv|cvc|cardnumber|onetimecode|verificationcode|xapikey)$/;

const FORMATS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /\bsk-(?:or-|ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\b(?:whsec|nem)_[A-Za-z0-9_-]{8,}/g,
  /\bnk_[A-Za-z0-9]{1,32}_[A-Za-z0-9]{16,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bya29\.[0-9A-Za-z_-]{20,}/g,
  /\bxox[abprs]-[0-9A-Za-z-]{10,}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,}/g,
];

/** Each keeps its first group (what the value was) and replaces the rest. */
const MARKED: ReadonlyArray<RegExp> = [
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(Basic\s+)[A-Za-z0-9+/]{12,}={0,2}/g,
  // A header line, as curl or a server prints it.
  /\b((?:set-cookie|cookie|authorization|x-api-key)\s*:\s*)(?![\s"'])[^\r\n"'\\]{6,}/gi,
  // user:password@ inside an address.
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"']{0,128}:)[^\s/@"']{3,}(?=@)/gi,
  // Address parameters.
  /([?&#](?:access_token|refresh_token|id_token|token|api_?key|key|secret|client_secret|password|sig|signature|x-amz-signature|x-amz-security-token|auth|code)=)[^&#\s"'\\]{6,}/gi,
  // NAME=value and "name": "value", in env files, shell output, JSON inside text.
  /((?:password|passwd|secret|secret_access_key|api_?key|private_?key|(?:access|refresh|auth|session|bot)_?token|_token\b|\btoken)[A-Za-z0-9_]{0,24}\\?["']?\s*[:=]\s*\\?["']?)(?!\[secret)(?![A-Za-z_$][\w$.]*\()(?=[^\s"'\\,;&}]*[^\s"'\\,;&}0-9.])[^\s"'\\,;&}]{6,}/gi,
  // Command options.
  /(--(?:password|token|api-key|secret|client-secret)(?:=|\s+)["']?)[^\s"']{4,}/gi,
  /(\s(?:-u|--user)\s+["']?[^\s:"']{1,128}:)[^\s"']{3,}/g,
  /((?:verification|one[- ]time|login|security) (?:code|passcode|pin)(?: is)?\s*:?\s+)\d{4,8}\b/gi,
];

function scrubText(text: string, known: readonly string[]): string {
  let out = text;
  for (const value of known) out = out.split(value).join(HIDDEN);
  for (const pattern of FORMATS) out = out.replace(pattern, HIDDEN);
  for (const pattern of MARKED) out = out.replace(pattern, `$1${HIDDEN}`);
  // Payment card numbers: the card networks' first digits only, so that timestamps and ids stay.
  return out.replace(/\b(?:[3-6]|2[2-7])(?:[ -]?\d){12,18}\b/g, (found) => isLuhnValid(found) ? HIDDEN : found);
}

/** The values of the settings whose names say they are secret, so they are removed even when unmarked. */
export function secretValuesOf(env: object): string[] {
  return Object.entries(env).flatMap(([name, value]) =>
    typeof value === "string" && value.length >= 12 && /(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|ENCRYPTION_KEY)/.test(name) ? [value] : []);
}

export function scrubSecrets<T>(value: T, known: readonly string[] = []): T {
  const values = known.filter((item) => item.length >= 8);
  const walk = (item: unknown, depth: number): unknown => {
    if (typeof item === "string") return scrubText(item, values);
    if (!item || typeof item !== "object") return item;
    if (depth >= MAX_DEPTH) return HIDDEN;
    if (Array.isArray(item)) return item.map((entry) => walk(entry, depth + 1));
    if (item instanceof Date) return item;
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => [
      scrubText(key, values),
      (typeof entry === "string" || typeof entry === "number") && entry !== "" && SECRET_FIELD.test(key.toLowerCase().replace(/[^a-z0-9]/g, ""))
        ? HIDDEN : walk(entry, depth + 1),
    ]));
  };
  return walk(value, 0) as T;
}
