/**
 * Channel adapters — the unified ingress/egress layer for Space Assistants.
 *
 * The spec's appendices flag (repeatedly) that channels were hand-coded per platform
 * with no shared contract:
 *   @4211129 — "No Channel Adapter Interface — Adding a New Channel Requires Hand-Coding"
 *   @4198622 — "No Channel Formatting Layer"
 *   @4200734 — "No Cross-Channel Identity Resolution"
 *   @3190360 — "Channel Hub Normalization Missing"
 *
 * This is the fix: one `ChannelAdapter` interface. Inbound payloads (raw, channel-
 * specific) are normalized to a single shape; outbound messages are formatted per
 * channel. Adding a channel = adding an adapter, not editing core logic.
 *
 * Pure and dependency-free so it is unit-testable.
 */

import { verifyMetaSignature } from "../communications/provider-events/meta.js";

export { toNormalizedInboundMessage } from "../../../../packages/agent-sdk/src/channel-envelope.js";

export type ChannelType = "email" | "slack" | "discord" | "whatsapp" | "telegram" | "website";

export interface NormalizedInbound {
  channel: ChannelType;
  /** The sender's id ON that channel — combined with channel for a per-user session. */
  channel_user_id: string;
  text: string;
  /** Channel-native id used to dedupe re-delivered events. */
  external_id: string;
  timestamp: number;
  /** Provider conversation to reply to; distinct from the sender identity. */
  recipient_id?: string;
  /** Provider thread/reply anchor, when the event belongs to a thread. */
  thread_id?: string;
  /** The earlier message this one replies to, when the person tagged one. */
  reply_to?: { id: string; text: string; from_bot: boolean; has_picture: boolean };
}

/** Telegram puts the tagged message inside the new one. In a topic, the topic's first message is not a tag. */
function repliedMessage(message: Record<string, unknown>): Pick<NormalizedInbound, "reply_to"> {
  const replied = message["reply_to_message"] as Record<string, unknown> | undefined;
  if (!replied || typeof replied["message_id"] !== "number" || replied["forum_topic_created"]) return {};
  const words = replied["text"] ?? replied["caption"];
  return { reply_to: { id: String(replied["message_id"]), text: typeof words === "string" ? words.slice(0, 2_000) : "",
    from_bot: (replied["from"] as { is_bot?: unknown } | undefined)?.is_bot === true, has_picture: Array.isArray(replied["photo"]) } };
}

export interface OutboundMessage {
  text: string;
}

/** What a channel's webhook verifier needs — varies by channel (HMAC vs Ed25519 vs none). */
export interface SignatureInput {
  rawBody: string;
  headers: Record<string, string>;
  /** The space's per-channel signing secret (Slack signing secret / Discord public key / …). */
  secret: string;
  /**
   * The URL the provider believes it called. Twilio signs the URL along with the body, and the
   * worker cannot read it off the request: naelao-router rewrites the path before forwarding, so
   * `c.req.url` here is not what Twilio hashed. Supplied explicitly by the caller instead.
   * Ignored by every other adapter.
   */
  url?: string;
}

export interface ChannelAdapter {
  type: ChannelType;
  /** Normalize a raw channel payload; returns null if it isn't an actionable message. */
  normalizeInbound(raw: Record<string, unknown>): NormalizedInbound | null;
  /** Format an outbound message into the channel-native shape. */
  formatOutbound(msg: OutboundMessage): Record<string, unknown>;
  /**
   * Verify an inbound webhook actually came from this channel before any normalization
   * happens (spec "Outbound Webhooks Not Verified by Default" — applies symmetrically to
   * inbound channel ingress). Fail-closed: any error during verification is "not verified."
   */
  verifySignature(input: SignatureInput): Promise<boolean>;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function str(o: Record<string, unknown>, k: string): string | undefined {
  const v = o[k];
  return typeof v === "string" ? v : undefined;
}

const emailAdapter: ChannelAdapter = {
  type: "email",
  normalizeInbound(raw) {
    const from = str(raw, "from");
    const text = str(raw, "text") ?? str(raw, "body");
    const id = str(raw, "message_id") ?? str(raw, "id");
    if (!from || !text || !id) return null;
    return { channel: "email", channel_user_id: from.toLowerCase(), text, external_id: id, timestamp: Date.now() };
  },
  formatOutbound(msg) {
    return { body: msg.text, content_type: "text/plain" };
  },
  // Mailgun-style inbound: HMAC-SHA256(timestamp + token, signing_key) — the shared scheme
  // for inbound-parse webhooks that support signing at all (most do, modeled on Mailgun's).
  // Reject requests older than 5 minutes to block replay (same window as Slack).
  async verifySignature({ headers, secret }) {
    const timestamp = headers["x-mailgun-timestamp"] ?? headers["x-timestamp"];
    const token = headers["x-mailgun-token"] ?? headers["x-token"];
    const signature = headers["x-mailgun-signature"] ?? headers["x-signature"];
    if (!timestamp || !token || !signature || !secret) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
    try {
      const expected = await hmacSha256Hex(secret, `${timestamp}${token}`);
      return timingSafeEqual(expected, signature.toLowerCase());
    } catch {
      return false;
    }
  },
};

/** An outside chat that more people than the sender can read. Nothing of anyone's private chat or powers belongs there. */
export function isGroupChat(message: Pick<NormalizedInbound, "channel" | "channel_user_id" | "recipient_id">, raw: Record<string, unknown>): boolean {
  if (message.channel === "telegram") return Boolean(message.recipient_id) && message.recipient_id !== message.channel_user_id;
  // Slack direct chats have ids starting with D; channels and group messages do not.
  if (message.channel === "slack") return Boolean(message.recipient_id) && !message.recipient_id!.startsWith("D");
  return message.channel === "discord" && typeof raw["guild_id"] === "string";
}

const slackAdapter: ChannelAdapter = {
  type: "slack",
  normalizeInbound(raw) {
    // Ignore bot echoes (Slack sets bot_id on its own messages).
    if (raw["bot_id"]) return null;
    const user = str(raw, "user");
    const text = str(raw, "text");
    const ts = str(raw, "ts");
    const hasFiles = Array.isArray(raw["files"]) && raw["files"].length > 0;
    if (!user || (text === undefined && !hasFiles) || !ts) return null;
    const conversation = str(raw, "channel");
    const thread = str(raw, "thread_ts");
    return { channel: "slack", channel_user_id: user, text: text ?? "", external_id: ts, timestamp: Math.floor(Number(ts) * 1000) || Date.now(),
      ...(conversation ? { recipient_id: conversation } : {}), ...(thread ? { thread_id: thread } : {}) };
  },
  formatOutbound(msg) {
    return { text: msg.text, blocks: [{ type: "section", text: { type: "mrkdwn", text: msg.text } }] };
  },
  // Slack signing: HMAC-SHA256("v0:{timestamp}:{rawBody}", signing_secret) vs X-Slack-Signature
  // (prefixed "v0="). Reject requests older than 5 minutes to block replay.
  async verifySignature({ rawBody, headers, secret }) {
    const timestamp = headers["x-slack-request-timestamp"];
    const signature = headers["x-slack-signature"];
    if (!timestamp || !signature || !secret) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
    try {
      const expected = `v0=${await hmacSha256Hex(secret, `v0:${timestamp}:${rawBody}`)}`;
      return timingSafeEqual(expected, signature);
    } catch {
      return false;
    }
  },
};

/** The website chat (D12.M8). Only the agents worker builds these, after checking the visitor's token,
 *  so there is no provider signature and the public webhook route can never accept one. */
const websiteAdapter: ChannelAdapter = {
  type: "website",
  normalizeInbound(raw) {
    const visitor = str(raw, "visitor_id"), text = str(raw, "text"), id = str(raw, "id");
    return visitor && text && id ? { channel: "website", channel_user_id: visitor, text, external_id: id, timestamp: Date.now() } : null;
  },
  formatOutbound(msg) {
    return { text: msg.text };
  },
  async verifySignature() {
    return false;
  },
};

const discordAdapter: ChannelAdapter = {
  type: "discord",
  normalizeInbound(raw) {
    const command = raw["type"] === 2;
    // A slash command names its sender under `member.user` in a server and `user` in a direct message.
    const author = (command ? (raw["member"] as Record<string, unknown> | undefined)?.["user"] ?? raw["user"] : raw["author"]) as Record<string, unknown> | undefined;
    if (author?.["bot"]) return null;
    const userId = author ? str(author, "id") : undefined;
    const data = command ? raw["data"] as { name?: unknown; options?: Array<{ value?: unknown }> } | undefined : undefined;
    const options = (Array.isArray(data?.options) ? data.options : []).map(option => option?.value)
      .filter(value => typeof value === "string" || typeof value === "number").join(" ");
    const text = command ? options || (typeof data?.name === "string" ? `/${data.name}` : undefined) : str(raw, "content");
    const id = str(raw, "id");
    const hasAttachments = Array.isArray(raw["attachments"]) && raw["attachments"].length > 0;
    if (!userId || (text === undefined && !hasAttachments) || !id) return null;
    // Replies are posted to the channel the message came from, not to the person's id.
    const conversation = str(raw, "channel_id");
    return { channel: "discord", channel_user_id: userId, text: text ?? "", external_id: id, timestamp: Date.now(),
      ...(conversation ? { recipient_id: conversation } : {}) };
  },
  formatOutbound(msg) {
    return { content: msg.text };
  },
  // Discord signing: Ed25519 over (timestamp + rawBody) vs X-Signature-Ed25519, verified
  // against the application's public key (hex). `secret` here IS the public key, not a
  // shared HMAC secret — Discord's scheme is asymmetric. Reject requests older than 5
  // minutes to block replay (same window as Slack).
  async verifySignature({ rawBody, headers, secret }) {
    const signature = headers["x-signature-ed25519"];
    const timestamp = headers["x-signature-timestamp"];
    if (!signature || !timestamp || !secret) return false;
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        hexToBytes(secret),
        { name: "Ed25519" },
        false,
        ["verify"]
      );
      return await crypto.subtle.verify(
        "Ed25519",
        key,
        hexToBytes(signature),
        new TextEncoder().encode(timestamp + rawBody)
      );
    } catch {
      return false;
    }
  },
};

// WhatsApp Business (Meta Cloud API) — the customer-facing business-number bot use case.
// Inbound webhook shape: entry[0].changes[0].value.messages[0] (delivery-receipt "statuses"
// callbacks have no `messages` array and are correctly ignored). Outbound goes through the
// Cloud API's /messages endpoint (handled by the notifications dispatch layer, not here).
const whatsappAdapter: ChannelAdapter = {
  type: "whatsapp",
  normalizeInbound(raw) {
    const entry = (raw["entry"] as Array<Record<string, unknown>> | undefined)?.[0];
    const change = (entry?.["changes"] as Array<Record<string, unknown>> | undefined)?.[0];
    const value = change?.["value"] as Record<string, unknown> | undefined;
    const message = (value?.["messages"] as Array<Record<string, unknown>> | undefined)?.[0];
    if (!message) return null; // status callback (sent/delivered/read) or malformed — not actionable

    const from = str(message, "from");
    const id = str(message, "id");
    const textBody = (message["text"] as Record<string, unknown> | undefined)?.["body"];
    const reply = (message["interactive"] as Record<string, unknown> | undefined)?.["button_reply"] as Record<string, unknown> | undefined;
    const text = typeof textBody === "string" ? textBody : typeof reply?.["id"] === "string" && /^(?:review:[a-zA-Z0-9_-]{1,48}|ad_[a-f0-9]{48})$/.test(reply["id"]) ? reply["id"] : undefined;
    const isVoiceNote = message["type"] === "audio" && typeof (message["audio"] as Record<string, unknown> | undefined)?.["id"] === "string";
    if (!from || !id || (text === undefined && !isVoiceNote)) return null; // unsupported non-text messages remain ignored

    const ts = str(message, "timestamp");
    return { channel: "whatsapp", channel_user_id: from, text: text ?? "", external_id: id, timestamp: ts ? Number(ts) * 1000 : Date.now() };
  },
  formatOutbound(msg) {
    return { messaging_product: "whatsapp", type: "text", text: { body: msg.text } };
  },
  // Meta Cloud API signing: HMAC-SHA256(rawBody, app_secret) vs X-Hub-Signature-256; `secret` is the WhatsApp App Secret.
  // Verification lives in the provider-event module (MS-46, MR-EVT-6); behavior is unchanged.
  verifySignature: ({ rawBody, headers, secret }) => verifyMetaSignature({ rawBody, headers, secret }),
};


/**
 * Telegram — the channel a business with no money can actually start on.
 *
 * Deliberately added ahead of Signal/iMessage (which OpenClaw also ships): those need a real phone
 * number bound to a long-running local process, which is exactly the single-operator assumption a
 * multi-tenant platform can't make. Telegram is a plain HTTPS webhook, free, with no per-message
 * billing, no business verification and no 24-hour reply window — the opposite of WhatsApp on
 * every axis that matters to a $0-budget business.
 *
 * Auth is different from every other adapter here and worth being explicit about: Telegram does
 * not sign its payloads. What it offers instead is a secret token the bot owner chooses when
 * registering the webhook, echoed back on every request in X-Telegram-Bot-Api-Secret-Token. So the
 * `secret` stored for this channel is that token, compared in constant time — it is a shared
 * bearer secret, not a signature over the body, and anyone who learns it can forge messages. That
 * is Telegram's own design, not a shortcut taken here.
 */
const telegramAdapter: ChannelAdapter = {
  type: "telegram",
  normalizeInbound(raw) {
    const callback = raw["callback_query"] as Record<string, unknown> | undefined;
    if (callback) {
      const message = callback["message"] as Record<string, unknown> | undefined;
      const chat = message?.["chat"] as Record<string, unknown> | undefined;
      const from = callback["from"] as Record<string, unknown> | undefined;
      const data = callback["data"];
      // Executive controls require a private human conversation, never a shared group identity.
      if (!from || chat?.["type"] !== "private" || chat["id"] !== from["id"] || typeof data !== "string" || !/^(?:review:[a-zA-Z0-9_-]{1,48}|ad_[a-f0-9]{48})$/.test(data)) return null;
      return { channel: "telegram", channel_user_id: String(from["id"]), recipient_id: String(chat["id"]), text: data, external_id: `callback:${String(callback["id"])}`, timestamp: Date.now() };
    }
    const message = raw["message"] as Record<string, unknown> | undefined;
    if (!message) return null;
    // A picture or file carries its words as a caption.
    const text = typeof message["text"] === "string" ? message["text"] : typeof message["caption"] === "string" ? message["caption"] : "";
    const hasMedia = (Array.isArray(message["photo"]) && message["photo"].length > 0) || ["document", "audio", "voice", "video", "animation", "video_note", "sticker"]
      .some((kind) => message[kind] && typeof message[kind] === "object");
    if (!text.trim() && !hasMedia) return null;

    const from = message["from"] as Record<string, unknown> | undefined;
    const chat = message["chat"] as Record<string, unknown> | undefined;
    // Keep external subject identity and the reply destination separate. Group chats share a
    // destination but each participant gets a distinct extension session.
    const conversationId = chat?.["id"] ?? from?.["id"];
    if (conversationId === undefined || conversationId === null) return null;
    const subjectId = from?.["id"] ?? conversationId;

    const messageId = message["message_id"];
    const date = message["date"];
    return {
      channel: "telegram",
      channel_user_id: String(subjectId),
      recipient_id: String(conversationId),
      ...(typeof message["message_thread_id"] === "number" ? { thread_id: String(message["message_thread_id"]) } : {}),
      ...repliedMessage(message),
      text,
      // message_id is only unique per chat, so the dedupe key has to carry both.
      external_id: `${String(conversationId)}:${String(messageId ?? "")}`,
      timestamp: typeof date === "number" ? date * 1000 : Date.now(),
    };
  },
  formatOutbound(msg) {
    return { text: msg.text };
  },
  async verifySignature({ headers, secret }) {
    if (!secret) return false;
    const provided = headers["x-telegram-bot-api-secret-token"];
    if (!provided) return false;
    return timingSafeEqual(provided, secret);
  },
};

/**
 * WhatsApp over Twilio, as an alternative to Meta's Cloud API.
 *
 * Both are "WhatsApp" as far as the rest of the platform is concerned — same channel, same
 * pairing, same inbox. They differ only in what the operator has to obtain. Meta's Cloud API
 * needs a verified Business account and a registered number; Twilio's sandbox can simplify
 * testing, while production availability and charges depend on account, sender, and market.
 * That difference is the whole reason this exists: a platform with no WhatsApp
 * number can offer none of this, and "apply for a Business account" is not a 60-second answer.
 *
 * Two things differ mechanically from Meta and both matter:
 *  - Inbound is FORM-ENCODED, not JSON (the same shape as Twilio's SMS webhook).
 *  - The signature covers the URL as well as the body, so it can't be checked against the
 *    request this worker received — see SignatureInput.url.
 */
export const twilioWhatsappAdapter: ChannelAdapter = {
  type: "whatsapp",
  normalizeInbound(raw) {
    // Twilio addresses are "whatsapp:+15551234567"; strip the scheme so a paired conversation id
    // looks the same whichever transport delivered it.
    const from = (str(raw, "From") ?? "").replace(/^whatsapp:/, "");
    const text = str(raw, "Body") ?? "";
    const id = str(raw, "MessageSid") ?? str(raw, "SmsMessageSid") ?? "";
    const hasMedia = Number(str(raw, "NumMedia") ?? 0) > 0;
    if (!from || (!text.trim() && !hasMedia) || !id) return null;
    return { channel: "whatsapp", channel_user_id: from, text, external_id: id, timestamp: Date.now() };
  },
  formatOutbound(msg) {
    return { Body: msg.text };
  },
  /**
   * Twilio's scheme: HMAC-SHA1 over the full URL with every POST parameter appended in key order,
   * base64-encoded, compared against X-Twilio-Signature. The secret is the account's auth token.
   */
  async verifySignature({ rawBody, headers, secret, url }) {
    const provided = headers["x-twilio-signature"];
    if (!provided || !secret || !url) return false;
    try {
      const params = new URLSearchParams(rawBody);
      const keys = [...new Set([...params.keys()])].sort();
      let payload = url;
      for (const k of keys) payload += k + (params.get(k) ?? "");
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-1" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
      const expected = btoa(String.fromCharCode(...new Uint8Array(sig)));
      return timingSafeEqual(expected, provided);
    } catch {
      return false;
    }
  },
};

const ADAPTERS: Record<ChannelType, ChannelAdapter> = {
  email: emailAdapter,
  slack: slackAdapter,
  discord: discordAdapter,
  website: websiteAdapter,
  whatsapp: whatsappAdapter,
  telegram: telegramAdapter,
};

export function getAdapter(type: string): ChannelAdapter | undefined {
  return (ADAPTERS as Record<string, ChannelAdapter>)[type];
}

export function isChannelType(t: string): t is ChannelType {
  return t === "email" || t === "slack" || t === "discord" || t === "whatsapp" || t === "telegram" || t === "website";
}

/**
 * Per-user session key (appendix @3245389 / @2908507 / @1995937: sessions keyed by
 * channel TYPE only made all Slack users share one session — cross-user data bleed).
 * The key MUST include the channel-specific user id.
 */
export function sessionKey(channel: ChannelType, channelUserId: string): string {
  return `${channel}:${channelUserId}`;
}
