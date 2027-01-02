import PostalMime from "postal-mime";

/**
 * One inbound MIME parser for every Naelao mail path (spec D12b.M1.4 and D12b.8.4). Raw bytes in,
 * a bounded, transport-neutral view out. Callers keep the raw bytes (R2) and never trust HTML.
 */

export const INBOUND_MAX_MESSAGE_BYTES = 20 * 1024 * 1024;
export const INBOUND_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const INBOUND_MAX_ATTACHMENTS = 10;
export const INBOUND_MAX_ATTACHMENTS_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;
const MAX_LINKS = 32;

export type InboundLimitCode = "message_too_large" | "too_many_attachments" | "attachment_too_large" | "attachments_total_too_large" | "missing_sender" | "parse_failed";

export class InboundLimitError extends Error {
  constructor(readonly code: InboundLimitCode) {
    super(code);
    this.name = "InboundLimitError";
  }
}

export interface InboundAttachment {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ParsedInbound {
  from: string;
  subject: string;
  /** Message-ID without angle brackets, or `raw-<sha256 of bytes>` when the header is absent. */
  messageId: string;
  messageIdFromHeader: boolean;
  inReplyTo: string | null;
  references: string[];
  /** Every To and Cc address, lower case. */
  addressed: string[];
  headers: Array<{ key: string; value: string }>;
  text: string;
  links: string[];
  attachments: InboundAttachment[];
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function normalizeId(value: string | null | undefined): string | null {
  const id = (value ?? "").trim().replace(/^<|>$/g, "").trim();
  return id && id.length <= 998 ? id : null;
}

function htmlToText(html: string): string {
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n").replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"').replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

function attachmentBytes(content: unknown): Uint8Array {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  if (typeof content === "string") return new TextEncoder().encode(content);
  return new Uint8Array();
}

export async function parseInboundMime(raw: Uint8Array): Promise<ParsedInbound> {
  if (raw.byteLength > INBOUND_MAX_MESSAGE_BYTES) throw new InboundLimitError("message_too_large");
  let parsed: Awaited<ReturnType<typeof PostalMime.parse>>;
  try {
    parsed = await PostalMime.parse(raw as never, { attachmentEncoding: "arraybuffer", maxNestingDepth: 5, maxRfc822NestingDepth: 2 });
  } catch {
    throw new InboundLimitError("parse_failed");
  }
  const from = (parsed.from?.address ?? "").trim().toLowerCase();
  if (!from) throw new InboundLimitError("missing_sender");

  const headerId = normalizeId(parsed.messageId);
  const messageId = headerId ?? `raw-${await sha256Hex(raw)}`;
  const references = [...new Set([...(parsed.references ?? "").matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]!))].slice(-20);

  const atts = parsed.attachments ?? [];
  if (atts.length > INBOUND_MAX_ATTACHMENTS) throw new InboundLimitError("too_many_attachments");
  let total = 0;
  const attachments = atts.map((attachment, index) => {
    const bytes = attachmentBytes(attachment.content);
    if (bytes.byteLength > INBOUND_MAX_ATTACHMENT_BYTES) throw new InboundLimitError("attachment_too_large");
    total += bytes.byteLength;
    if (total > INBOUND_MAX_ATTACHMENTS_TOTAL_BYTES) throw new InboundLimitError("attachments_total_too_large");
    const filename = (attachment.filename ?? `attachment-${index + 1}`).replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 200) || "attachment";
    const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mimeType ?? "") ? attachment.mimeType!.toLowerCase() : "application/octet-stream";
    return { filename, mimeType, bytes };
  });

  const html = parsed.html ?? "";
  const links = [...new Set([...html.matchAll(/href\s*=\s*["'](https:\/\/[^"']+)["']/gi)].slice(0, MAX_LINKS).map((m) => m[1]!.replaceAll("&amp;", "&")))];
  const text = (parsed.text ?? htmlToText(html)).trim().slice(0, MAX_TEXT_CHARS);
  const subject = (parsed.subject ?? "").replace(/[\r\n\0]/g, " ").slice(0, 998);

  return {
    from,
    subject,
    messageId,
    messageIdFromHeader: headerId !== null,
    inReplyTo: normalizeId(parsed.inReplyTo),
    references,
    addressed: [...(parsed.to ?? []), ...(parsed.cc ?? [])].flatMap((entry) => "group" in entry && entry.group ? entry.group : [entry])
      .map((entry) => (entry.address ?? "").trim().toLowerCase()).filter(Boolean),
    headers: (parsed.headers ?? []).map((h) => ({ key: h.key, value: h.value })),
    text,
    links,
    attachments,
  };
}
