import type { AssistantMailMessage, ChannelExtensionInboxEvent } from "@/lib/api";
import type { UnifiedInboxMessage } from "@/lib/unified-inbox";
import { channelName } from "../channels/catalogue";

interface Base { key: string; at: number; title: string; sub: string; channel: string; waiting: boolean; botId: string | undefined }
export interface ClientItem extends Base { kind: "client"; addon: { id: string; name: string }; event: ChannelExtensionInboxEvent }
export interface MailItem extends Base { kind: "mail"; mail: AssistantMailMessage }
export interface OtherItem extends Base { kind: "other"; message: UnifiedInboxMessage }
export type Item = ClientItem | MailItem | OtherItem;

const time = (value: string | number): number => { const at = new Date(value).getTime(); return Number.isNaN(at) ? 0 : at; };
export const incoming = (mail: AssistantMailMessage): boolean => mail.direction !== "outbound" && !["draft", "approved"].includes(mail.status);

/** A client waits for a person when the bot stopped, couldn't answer, or the message was given to someone. */
export const clientWaits = (event: ChannelExtensionInboxEvent): boolean => !event.human_reply_status && (event.human_takeover || Boolean(event.assigned_to) || event.status === "failed" || event.status === "uncertain");
export function clientStatus(event: ChannelExtensionInboxEvent): string {
  if (event.human_reply_status) return event.human_reply_status === "sent" ? "Your team answered" : event.human_reply_status === "uncertain" ? "Not sure your reply arrived" : "Your reply is on its way";
  if (event.human_takeover) return "Waits for your team";
  return { queued: "In line", processing: "Working on it", running: "Working on it", delivering: "Answer is on its way", sent: "Answered", uncertain: "Not sure the answer arrived", failed: "Couldn't answer" }[event.status];
}
export const busyEvent = (event: ChannelExtensionInboxEvent): boolean => ["processing", "running", "delivering"].includes(event.status);
const MAIL: Record<string, string> = { draft: "Waits for you", approved: "Ready to send", sending: "Going out", sent: "Sent", delivered: "Delivered", failed: "Didn't go out", received: "Received", indeterminate: "Not sure it went out", uncertain: "Not sure it went out" };
export const mailStatus = (status: string): string => MAIL[status] ?? "";

export const fromClient = (event: ChannelExtensionInboxEvent, addon: { id: string; name: string }, botId: string): ClientItem => ({
  kind: "client", key: `client:${addon.id}:${event.event_id}`, at: event.created_at, title: event.text.trim() || "Sent a file", sub: `${channelName(event.channel)}, ${clientStatus(event).toLowerCase()}`, channel: event.channel, waiting: clientWaits(event), botId, addon, event,
});
export const fromMail = (mail: AssistantMailMessage, botId: string | undefined): MailItem => ({
  kind: "mail", key: `mail:${botId ?? "space"}:${mail.id}`, at: time(mail.created_at), title: mail.subject || "No subject", sub: [incoming(mail) ? mail.sender : `To ${mail.recipient}`, mailStatus(mail.status)].filter(Boolean).join(", "), channel: mail.channel || "email", waiting: mail.status === "draft" || mail.status === "approved", botId, mail,
});
export const fromOther = (message: UnifiedInboxMessage, botId: string | undefined): OtherItem => ({ kind: "other", key: message.key, at: time(message.createdAt), title: message.subject === "(no subject)" ? "No subject" : message.subject, sub: message.sender, channel: "email", waiting: false, botId, message });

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
  const text = at.toLocaleString([], same ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return due < now ? { late: true, text: `Late. Answer was due ${text}` } : { late: false, text: `Answer by ${text}` };
}
export const REPLY_TIMES = [5, 15, 30, 60, 240, 1440, 10080];
export const spell = (minutes: number): string => { const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [minutes / 60, "hour"] : [minutes / 1440, "day"]; return `${count} ${unit}${count === 1 ? "" : "s"}`; };
export const canReplay = (text: string): boolean => Boolean(text.trim()) && text.length <= 2_000 && new TextEncoder().encode(text).byteLength <= 8_000;

type Loose = Record<string, unknown>;
const loose = (value: unknown): Loose | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Loose : null;
const pick = (from: Loose, ...keys: string[]): string => { for (const key of keys) { const value = from[key]; if (typeof value === "string" && value) return value; } return ""; };
/** A message from an AgentMail inbox, whatever it is wrapped in. */
export function readOther(value: unknown): { text: string; files: Array<{ id: string; name: string }> } {
  let message = loose(value) ?? {};
  for (let next: Loose | null = message; next;) { message = next; next = loose(message.message) ?? loose(message.data) ?? loose(message.result); }
  const files = Array.isArray(message.attachments) ? message.attachments.map(loose).filter((file): file is Loose => file !== null) : [];
  const html = pick(message, "html").replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").trim();
  return { text: pick(message, "extracted_text", "text", "body", "preview", "snippet") || html, files: files.map((file, index) => ({ id: pick(file, "attachment_id", "attachmentId", "id"), name: pick(file, "filename", "name") || `File ${index + 1}` })).filter((file) => file.id) };
}
