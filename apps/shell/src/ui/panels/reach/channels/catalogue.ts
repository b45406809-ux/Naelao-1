import { t } from "@/lib/i18n/screens/bots";
import type { ChannelLink } from "@/lib/api";

export type ChannelId = "telegram" | "whatsapp" | "phone" | "email" | "voice" | "slack" | "discord" | "website";
export interface Channel {
  id: ChannelId; name: string; about: string;
  /** The person can bring their own app: what to paste, and where the other company shows it. */
  own?: { label: string; where: string };
}

export const CHANNELS: readonly Channel[] = [
  { id: "telegram", name: "Telegram", get about() { return t("bots.ch.telegram"); }, own: { get label() { return t("bots.ch.telegram.l"); }, get where() { return t("bots.ch.telegram.w"); } } },
  { id: "whatsapp", name: "WhatsApp", get about() { return t("bots.ch.whatsapp"); }, own: { get label() { return t("bots.ch.whatsapp.l"); }, get where() { return t("bots.ch.whatsapp.w"); } } },
  { id: "phone", get name() { return t("bots.ch.phone.n"); }, get about() { return t("bots.ch.phone"); } },
  { id: "email", get name() { return t("bots.ch.email.n"); }, get about() { return t("bots.ch.email"); } },
  { id: "voice", get name() { return t("bots.ch.voice.n"); }, get about() { return t("bots.ch.voice"); } },
  { id: "slack", name: "Slack", get about() { return t("bots.ch.slack"); }, own: { get label() { return t("bots.ch.slack.l"); }, get where() { return t("bots.ch.slack.w"); } } },
  { id: "discord", name: "Discord", get about() { return t("bots.ch.discord"); }, own: { get label() { return t("bots.ch.discord.l"); }, get where() { return t("bots.ch.discord.w"); } } },
  { id: "website", get name() { return t("bots.ch.website.n"); }, get about() { return t("bots.ch.website"); } },
];
export const channel = (id: string | undefined): Channel | undefined => CHANNELS.find((item) => item.id === id);
export const channelName = (id: string): string => channel(id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);

export interface Facts { links: ChannelLink[]; botId?: string | undefined; email?: string | null | undefined; emailOn?: boolean | undefined; phone?: { number: string | null; status: string } | null | undefined; voiceOn?: boolean | undefined; botName: (id: string) => string | undefined }

/** The connection this scope manages itself; another bot's connection is only mentioned. */
export const ownLink = (links: ChannelLink[], id: string, botId?: string): ChannelLink | undefined => links.find((link) => link.channel === id && (link.project_id ?? undefined) === botId);

export function statusOf(id: ChannelId, facts: Facts): { on: boolean; text: string } {
  if (id === "email") return facts.email && facts.emailOn !== false ? { on: true, text: t("bots.on") } : { on: false, text: facts.email ? t("bots.off") : t("bots.notSetUp") };
  if (id === "phone") {
    const phone = facts.phone;
    if (!phone || ["released", "detached"].includes(phone.status)) return { on: false, text: t("bots.notConnected") };
    return phone.status === "active" ? { on: true, text: t("bots.on") } : { on: false, text: t("bots.needsLook") };
  }
  if (id === "voice") return facts.voiceOn ? { on: true, text: t("bots.on") } : { on: false, text: t("bots.off") };
  const link = ownLink(facts.links, id, facts.botId);
  if (link) return link.enabled ? { on: true, text: t("bots.on") } : { on: false, text: t("bots.turnedOff") };
  const other = facts.botId ? undefined : facts.links.find((item) => item.channel === id && item.enabled && item.project_id);
  if (other) return { on: true, text: t("bots.onFor", { name: facts.botName(other.project_id!) ?? t("bots.aBot.lc") }) };
  return { on: false, text: t("bots.notConnected") };
}

const TELEGRAM: Record<string, string> = {
  get telegram_bot_token_invalid() { return t("bots.tg.e1"); },
  get telegram_bot_token_rejected() { return t("bots.tg.e2"); },
  get platform_bot_token_not_allowed() { return t("bots.tg.e3"); },
  get telegram_already_connected() { return t("bots.tg.e4"); },
  get telegram_bot_already_connected() { return t("bots.tg.e5"); },
  get telegram_webhook_already_configured() { return t("bots.tg.e6"); },
  get air_gap_egress_denied() { return t("bots.tg.e7"); },
};
export const telegramReason = (cause: unknown): string => {
  const text = cause instanceof Error ? cause.message : String(cause);
  const code = Object.keys(TELEGRAM).find((key) => text.includes(key));
  return code ? TELEGRAM[code]! : t("bots.tg.e0");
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
