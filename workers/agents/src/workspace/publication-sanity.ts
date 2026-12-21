// D07.P15.a: the basic sanity check a project without its own checks gets at checked publication, so work
// is not stranded and nothing obviously broken or secret reaches the canonical branch. Pure, no I/O.
// A finding is reported as a conflict on that path (reason `sanity_*`), so both sessions are told through
// the existing conflict path; it never prints the matched text.

export type SanityReason = "sanity_secret" | "sanity_invalid_json" | "sanity_file_too_large";

/** A single changed file larger than this is not published without review. */
export const SANITY_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Text scanning is bounded: a file or a publication larger than this is size-checked but not scanned. */
export const SANITY_SCAN_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const SANITY_SCAN_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bsk-(?:or-v1-|ant-)?[A-Za-z0-9_-]{32,}/,
  /\bnps_[A-Za-z0-9]{24,}/,
];

export function isSanityScanPath(path: string): boolean {
  return /\.(?:txt|md|json|ya?ml|toml|env|ini|cfg|conf|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|sh|html|css|csv)$/i.test(path)
    || /(?:^|\/)\.env[^/]*$/i.test(path);
}

/** A reason this changed file should not be published as-is, or null. */
export function sanityFinding(path: string, size: number, bytes?: Uint8Array): SanityReason | null {
  if (size > SANITY_MAX_FILE_BYTES) return "sanity_file_too_large";
  if (!bytes || size > SANITY_SCAN_MAX_FILE_BYTES || bytes.byteLength > SANITY_SCAN_MAX_FILE_BYTES || !isSanityScanPath(path)) return null;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes); } catch { return null; }
  if (/\.json$/i.test(path) && text.trim()) {
    try { JSON.parse(text); } catch { return "sanity_invalid_json"; }
  }
  return SECRET_PATTERNS.some((pattern) => pattern.test(text)) ? "sanity_secret" : null;
}
