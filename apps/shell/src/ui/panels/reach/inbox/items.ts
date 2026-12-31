import { t } from "@/lib/i18n/screens/bots";
import { dateLocale } from "@/lib/i18n/translator";
import type { AssistantMailMessage, ChannelExtensionInboxEvent } from "@/lib/api";
import { channelName } from "../channels/catalogue";

interface Base { key: string; at: number; title: string; sub: string; channel: string; waiting: boolean; botId: string | undefined }
export interface ClientItem extends Base { kind: "client"; addon: { id: string; name: string }; event: ChannelExtensionInboxEvent }
export interface MailItem extends Base { kind: "mail"; mail: AssistantMailMessage }
export type Item = ClientItem | MailItem;

const time = (value: string | number): number => { const at = new Date(value).getTime(); return Number.isNaN(at) ? 0 : at; };
export const incoming = (mail: AssistantMailMessage): boolean => mail.direction !== "outbound" && !["draft", "approved"].includes(mail.status);

/** A client waits for a person when the bot stopped, couldn't answer, or the message was given to someone. */
export const clientWaits = (event: ChannelExtensionInboxEvent): boolean => !event.human_reply_status && (event.human_takeover || Boolean(event.assigned_to) || event.status === "failed" || event.status === "uncertain");
export function clientStatus(event: ChannelExtensionInboxEvent): string {
  if (event.human_reply_status) return event.human_reply_status === "sent" ? t("bots.cl.teamAnswered") : event.human_reply_status === "uncertain" ? t("bots.cl.unsureYour") : t("bots.cl.onWay");
  if (event.human_takeover) return t("bots.cl.waitsTeam");
  return { queued: t("bots.cl.queued"), processing: t("bots.cl.working"), running: t("bots.cl.working"), delivering: t("bots.cl.delivering"), sent: t("bots.cl.answered"), uncertain: t("bots.cl.unsureAns"), failed: t("bots.cl.failed") }[event.status];
}
export const busyEvent = (event: ChannelExtensionInboxEvent): boolean => ["processing", "running", "delivering"].includes(event.status);
const MAIL: Record<string, string> = { get draft() { return t("bots.ml.draft"); }, get approved() { return t("bots.ml.approved"); }, get sending() { return t("bots.goingOut"); }, get sent() { return t("bots.pw.sent"); }, get delivered() { return t("bots.ml.delivered"); }, get failed() { return t("bots.pw.failed"); }, get received() { return t("bots.ml.received"); }, get indeterminate() { return t("bots.pw.unsure"); }, get uncertain() { return t("bots.pw.unsure"); } };
export const mailStatus = (status: string): string => MAIL[status] ?? "";

export const fromClient = (event: ChannelExtensionInboxEvent, addon: { id: string; name: string }, botId: string): ClientItem => ({
  kind: "client", key: `client:${addon.id}:${event.event_id}`, at: event.created_at, title: event.text.trim() || t("bots.sentFile"), sub: `${channelName(event.channel)}, ${clientStatus(event).toLowerCase()}`, channel: event.channel, waiting: clientWaits(event), botId, addon, event,
});
export const fromMail = (mail: AssistantMailMessage, botId: string | undefined): MailItem => ({
  kind: "mail", key: `mail:${botId ?? "space"}:${mail.id}`, at: time(mail.created_at), title: mail.subject || t("bots.noSubject"), sub: [incoming(mail) ? mail.sender : t("bots.toX", { recipient: mail.recipient }), mailStatus(mail.status)].filter(Boolean).join(", "), channel: mail.channel || "email", waiting: mail.status === "draft" || mail.status === "approved", botId, mail,
});

export type Show = "all" | "you" | "bots";
export function pickItems(items: Item[], { show, channel, text }: { show: Show; channel: string; text: string }): Item[] {
  const find = text.trim().toLowerCase();
  return items.filter((item) => (show === "all" || (show === "you") === item.waiting) && (!channel || item.channel === channel)
    // Mail is searched by the server, which also looks where we can't.
    && (!find || item.kind !== "client" || [item.event.text, item.event.reply_text, item.event.human_reply_text].some((part) => part?.toLowerCase().includes(find))))
    .sort((a, b) => b.at - a.at);
}
export const merge = (now: Item[], more: Item[]): Item[] => { const known = new Set(now.map((item) => item.key)); return [...now, ...more.filter((item) => !known.has(item.key))]; };

/** "Answer by 14:30", or that the time has passed. */
export function answerBy(due: number | null | undefined, now: number): { late: boolean; text: string } | null {
  if (due == null) return null;
  const at = new Date(due), same = at.toDateString() === new Date(now).toDateString();
  const text = at.toLocaleString(dateLocale(), same ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return due < now ? { late: true, text: t("bots.late", { time: text }) } : { late: false, text: t("bots.answerBy", { time: text }) };
}
export const REPLY_TIMES = [5, 15, 30, 60, 240, 1440, 10080];
export const spell = (minutes: number): string => { const [count, key] = minutes < 60 ? [minutes, "bots.nmin" as const] : minutes < 1440 ? [minutes / 60, "bots.nhour" as const] : [minutes / 1440, "bots.nday" as const]; return t(key, { count, n: count }); };
export const canReplay = (text: string): boolean => Boolean(text.trim()) && text.length <= 2_000 && new TextEncoder().encode(text).byteLength <= 8_000;
