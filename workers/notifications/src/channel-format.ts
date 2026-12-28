/**
 * Outbound formatting and splitting for customer channels (spec D12.M5.1, D12.8.6).
 * Pure functions: each channel gets text within its provider limit, in order, with its own
 * markup, and buttons capped to what the provider accepts.
 */

export type OutboundChannel = "discord" | "telegram" | "whatsapp" | "sms" | "slack";

/** Provider hard limits. Slack allows 40,000 characters but replies are split at 3,000 for readability. */
export const CHANNEL_MAX_LENGTH: Record<OutboundChannel, number> = {
  discord: 2000,
  telegram: 4096,
  whatsapp: 4096,
  sms: 1600,
  slack: 3000,
};

/** SMS segment size for an estimate (GSM-7 single segment is 160 characters). */
export const SMS_SEGMENT_CHARS = 153;

const MAX_BUTTONS: Record<OutboundChannel, number> = {
  discord: 25,
  telegram: 100,
  whatsapp: 3,
  sms: 0,
  slack: 25,
};

const WHATSAPP_BUTTON_TITLE_MAX = 20;

/** Split on blank lines, then sentence ends, then whitespace, then a hard cut as a last resort. */
export function splitForChannel(text: string, channel: OutboundChannel): string[] {
  const limit = CHANNEL_MAX_LENGTH[channel];
  const normalized = text.replace(/\r\n/g, "\n");
  if (normalized.length <= limit) return normalized.length ? [normalized] : [];
  const chunks: string[] = [];
  let rest = normalized;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    let cut = -1;
    const paragraph = window.lastIndexOf("\n\n");
    if (paragraph > 0) cut = paragraph + 2;
    if (cut < 0) {
      const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
      if (sentence > 0) cut = sentence + 2;
    }
    if (cut < 0) {
      const space = window.lastIndexOf(" ");
      if (space > 0) cut = space + 1;
    }
    // A hard cut never goes through the middle of a two-unit character (most emoji).
    if (cut <= 0) cut = /[\uD800-\uDBFF]/.test(rest[limit - 1]!) ? limit - 1 : limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length) chunks.push(rest);
  return chunks.filter((chunk) => chunk.length > 0);
}

/** Telegram MarkdownV2: every reserved character is escaped so plain text never fails to send. */
export function escapeTelegramMarkdownV2(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, (ch) => `\\${ch}`);
}

/** WhatsApp uses single asterisks for bold; double-asterisk Markdown is converted. */
export function toWhatsAppFormat(markdown: string): string {
  return markdown.replace(/\*\*(.+?)\*\*/g, "*$1*");
}

export interface ButtonAction { id: string; title: string }

export interface CappedButtons {
  buttons: ButtonAction[];
  /** Full action list for a list-message fallback when the channel cannot show every action. */
  listFallback: ButtonAction[] | null;
}

/** Caps buttons per channel. WhatsApp: at most 3 buttons with 20-character titles, else a list fallback. */
export function capButtons(channel: OutboundChannel, actions: ButtonAction[]): CappedButtons {
  const max = MAX_BUTTONS[channel];
  const titleMax = channel === "whatsapp" ? WHATSAPP_BUTTON_TITLE_MAX : Number.POSITIVE_INFINITY;
  const normalized = actions.map((action) => ({ id: action.id, title: action.title.slice(0, titleMax) }));
  const buttons = normalized.slice(0, max);
  const needsList = channel === "whatsapp" && normalized.length > max;
  return { buttons, listFallback: needsList ? normalized : null };
}

/** SMS segment estimate: how many billed segments a message of this length needs. */
export function smsSegmentEstimate(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / SMS_SEGMENT_CHARS);
}
