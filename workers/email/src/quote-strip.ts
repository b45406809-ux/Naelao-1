/**
 * New-content extraction for inbound replies (spec D12b.M1.7). Removes quoted history, signature
 * blocks and mobile footers so the model reads only what the sender wrote now. The full raw
 * message stays in R2; this is a view, never a storage transform.
 */

const CUT_PATTERNS: RegExp[] = [
  /^-{2,}\s*original message\s*-{2,}\s*$/i,
  /^on .{3,}\bwrote:\s*$/i,
  /^am .{3,}\bschrieb\b.*:\s*$/i,
  /^le .{3,}\ba écrit\s*:\s*$/i,
  /^-- ?$/,
  /^sent from my /i,
  /^get outlook for /i,
];

const HEADER_FROM = /^from:\s/i;
const HEADER_SENT = /^(sent|date):\s/i;

function isCutLine(line: string, next: string | undefined): boolean {
  const trimmed = line.trimEnd();
  if (CUT_PATTERNS.some((pattern) => pattern.test(trimmed))) return true;
  // Outlook-style inline header block: "From:" directly followed by "Sent:" or "Date:".
  return HEADER_FROM.test(trimmed) && next !== undefined && HEADER_SENT.test(next.trim());
}

export function stripQuotedText(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (isCutLine(line, lines[index + 1])) break;
    if (/^\s*>/.test(line)) continue;
    kept.push(line);
  }
  return kept.join("\n").replace(/\s+$/u, "");
}
