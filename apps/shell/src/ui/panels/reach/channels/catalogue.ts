import type { ChannelLink } from "@/lib/api";

export type ChannelId = "telegram" | "whatsapp" | "phone" | "email" | "voice" | "slack" | "discord" | "website";
export interface Channel {
  id: ChannelId; name: string; about: string;
  /** The person can bring their own app: what to paste, and where the other company shows it. */
  own?: { label: string; where: string };
}

export const CHANNELS: readonly Channel[] = [
  { id: "telegram", name: "Telegram", about: "Free and quick to set up", own: { label: "Webhook secret token", where: "You choose this token yourself. Use the same one as secret_token when you call setWebhook in Telegram." } },
  { id: "whatsapp", name: "WhatsApp", about: "Where most clients already are", own: { label: "App secret", where: "In Meta for Developers, open your app, then Settings, then Basic." } },
  { id: "phone", name: "Phone", about: "Calls and text messages" },
  { id: "email", name: "Email", about: "An address of its own" },
  { id: "voice", name: "Voice", about: "How it sounds on calls" },
  { id: "slack", name: "Slack", about: "For a team that works in Slack", own: { label: "Signing secret", where: "In Slack, open your app, then Basic Information, then App Credentials." } },
  { id: "discord", name: "Discord", about: "For a community server", own: { label: "Public key", where: "In the Discord Developer Portal, open your app, then General Information." } },
  { id: "website", name: "Website chat", about: "A chat button on your website" },
];
export const channel = (id: string | undefined): Channel | undefined => CHANNELS.find((item) => item.id === id);
export const channelName = (id: string): string => channel(id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);

export interface Facts { links: ChannelLink[]; botId?: string | undefined; email?: string | null | undefined; emailOn?: boolean | undefined; phone?: { number: string | null; status: string } | null | undefined; voiceOn?: boolean | undefined; botName: (id: string) => string | undefined }

/** The connection this scope manages itself; another bot's connection is only mentioned. */
export const ownLink = (links: ChannelLink[], id: string, botId?: string): ChannelLink | undefined => links.find((link) => link.channel === id && (link.project_id ?? undefined) === botId);

export function statusOf(id: ChannelId, facts: Facts): { on: boolean; text: string } {
  if (id === "email") return facts.email && facts.emailOn !== false ? { on: true, text: "On" } : { on: false, text: facts.email ? "Off" : "Not set up" };
  if (id === "phone") {
    const phone = facts.phone;
    if (!phone || ["released", "detached"].includes(phone.status)) return { on: false, text: "Not connected" };
    return phone.status === "active" ? { on: true, text: "On" } : { on: false, text: "Needs a look" };
  }
  if (id === "voice") return facts.voiceOn ? { on: true, text: "On" } : { on: false, text: "Off" };
  const link = ownLink(facts.links, id, facts.botId);
  if (link) return link.enabled ? { on: true, text: "On" } : { on: false, text: "Turned off" };
  const other = facts.botId ? undefined : facts.links.find((item) => item.channel === id && item.enabled && item.project_id);
  if (other) return { on: true, text: `On for ${facts.botName(other.project_id!) ?? "a bot"}` };
  return { on: false, text: "Not connected" };
}

const TELEGRAM: Record<string, string> = {
  telegram_bot_token_invalid: "That doesn't look like a token from BotFather. Copy the whole line it gave you.",
  telegram_bot_token_rejected: "Telegram didn't accept that token. Copy it again from BotFather.",
  platform_bot_token_not_allowed: "Use a Telegram bot of your own, not Naelao's.",
  telegram_already_connected: "This bot already has a Telegram bot.",
  telegram_bot_already_connected: "Another bot already uses that Telegram bot.",
  telegram_webhook_already_configured: "Another service already uses that Telegram bot. Make a new one with BotFather.",
  air_gap_egress_denied: "This Space blocks outside connections. An owner can change that in Settings.",
};
export const telegramReason = (cause: unknown): string => {
  const text = cause instanceof Error ? cause.message : String(cause);
  const code = Object.keys(TELEGRAM).find((key) => text.includes(key));
  return code ? TELEGRAM[code]! : "That didn't work. Try again in a minute.";
};

/** Website addresses from a text box, one per line, with https:// added where it is missing. */
export const siteList = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter(Boolean).map((item) => /^https?:\/\//i.test(item) ? item : `https://${item}`))];
export const chatCode = (widgetId: string, host: string, api: string): string => `<script src="${host}/widget/naelao-chat.js"></script>\n<naelao-chat widget-id="${widgetId}" api-url="${api}"></naelao-chat>`;
export const isPhoneNumberId = (text: string): boolean => /^\d{5,32}$/.test(text.trim());

/** What a channel add-on wants to read from the files people send. */
export function fileAccess(manifest: string): Set<"read_text" | "read_image"> {
  type Part = { kind?: string; attachmentAccess?: { mode?: unknown } };
  try {
    const value = JSON.parse(manifest) as { channels?: Part[]; bundle?: { primitives?: Part[] } };
    const parts = [...(Array.isArray(value.channels) ? value.channels : []), ...(Array.isArray(value.bundle?.primitives) ? value.bundle.primitives.filter((item) => item.kind === "channel") : [])];
    return new Set(parts.flatMap((part) => part?.attachmentAccess?.mode === "read_text" || part?.attachmentAccess?.mode === "read_image" ? [part.attachmentAccess.mode] : []));
  } catch { return new Set(); }
}
