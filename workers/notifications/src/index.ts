// G-N01: Notifications worker — email + in-app notification consumer
import { safeEmailBody } from "./safe-email-body.js";
import { telegramText } from "./telegram-text.js";
import { localizeServerText, recipientLanguage } from "./server-text.js";
import { isNotificationKind, type NotificationKind } from "./catalogue.js";
import { parseChannels } from "./preferences.js";
import { checkDispatchGate } from "./dispatch-gate.js";
import { CHANNEL_MAX_LENGTH, splitForChannel, toWhatsAppFormat, type OutboundChannel } from "./channel-format.js";
import { reconcileDeliveryAttempts, type DeliveryReconcileReport } from "./delivery-reconciler.js";
import { badRequest, errorResponse, mintInternalToken, requestId, requireInternalHmac, readBoundedRequestText, readBoundedResponseJson, readBoundedResponseText, RequestBodyTooLargeError, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { Hono, type Context } from "hono";
import { checkSsrf, isSpaceNetworkEgressDenied } from "@naelao/security";
import { buildCloudflareEmail, selectEmailProvider, sendViaCloudflareEmail, type CloudflareEmailBinding } from "./email-provider.js";
import { deliverWebhook, isEventType, openSubscriptionSecret, publishEvent, webhookSubscriptionLoader, type WebhookQueue, type WebhookQueueMessage } from "@naelao/webhooks";
import { signUnsubscribeToken, unsubscribeHeaders } from "./unsubscribe.js";
import { checkPushPreferences } from "./push-preferences.js";
import { pushTargetPath } from "./push-target.js";
import { decryptSubscription, deliverWebPush, encryptSubscription, hashEndpoint, validatePushSubscription, type BrowserPushSubscription } from "./web-push.js";
import { traced, traceHandlers, tracedQueue, entryTrace, runWithTrace } from "../../../packages/tracing/src/index.js";

// ── Env ───────────────────────────────────────────────────────────────────────

export interface NotificationsEnv {
  ENVIRONMENT: string;
  /** Cloudflare Email Service `send_email` binding (unrestricted). Preferred transport. */
  EMAIL?: CloudflareEmailBinding;
  /** `Name <addr>` sender for the Cloudflare provider; default `Naelao <no-reply@naelao.com>`. */
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  /** Legacy fallback only; used when no `EMAIL` binding is present. */
  RESEND_API_KEY?: string;
  RESEND_API_URL?: string;
  /** Domain-verification gap, live-confirmed 2026-08-07 (`wrangler tail`): this account owns
   *  ZERO DNS zones (CLAUDE.md Live Deployment Facts), so `naelao.com` — the address every send
   *  used to hardcode — was never verified in Resend and every real send 403'd
   *  ("The naelao.com domain is not verified"), silently swallowed by every caller's own
   *  best-effort try/catch. `onboarding@resend.dev` is Resend's own zero-setup sender that needs
   *  no domain verification and works today; a real branded domain can replace it here the
   *  moment one is registered and verified, with no code change. */
  RESEND_FROM_ADDRESS?: string;
  WEBHOOK_SIGNING_SECRET: string;
  PLATFORM_DB: D1Database;
  /** This worker's own queue, for event deliveries and their delayed retries (D20.M2.2). */
  NOTIFICATIONS_QUEUE?: Queue<unknown>;
  /** The public API origin, for links a recipient opens. Unset: no unsubscribe link is added. */
  PUBLIC_API_URL?: string;
  /** Internal Product-user inbox bridge; never publicly routable. */
  SPACES_WORKER?: Fetcher;
  // G-P11/G-P12: APNs push notification credentials (optional — push disabled if absent)
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_PRIVATE_KEY_BASE64?: string;
  APNS_BUNDLE_ID?: string;
  APNS_HOST?: string; // "api.push.apple.com" prod, "api.sandbox.push.apple.com" sandbox
  WEB_PUSH_VAPID_PUBLIC_KEY?: string;
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  WEB_PUSH_VAPID_SUBJECT?: string;
  /** Needed to resolve a space's own bot token / webhook URL for chat-channel replies. Optional:
   *  without it those channels degrade to delivered:false rather than crashing. */
  CREDENTIALS_WORKER?: Fetcher;
  PLATFORM_SECRET?: string;
  /**
   * Platform-app bot tokens, used when a business PAIRED a channel rather than bringing its own
   * app — there is no per-space credential in that case, because the connection belongs to
   * Naelao's app. Names match CHANNEL_SEND_CREDENTIAL so the lookup can fall through by key.
   */
  TELEGRAM_BOT_TOKEN?: string;
  SLACK_BOT_TOKEN?: string;
  DISCORD_BOT_TOKEN?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  /** Meta Graph API version in vN.N form. Set per deployment if Meta's current version advances. */
  WHATSAPP_GRAPH_API_VERSION?: string;
  /** Twilio as an alternative WhatsApp transport — platform-level, like the bot tokens above. */
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_WHATSAPP_NUMBER?: string;
}

/** Per-channel credential name in the vault — the token this worker needs to SEND, which is a
 *  different secret from the one used to VERIFY inbound (see CHANNEL_SECRET_CREDENTIAL in the
 *  agents worker). Slack/Discord/Telegram all reply through a bot token or webhook URL the owner
 *  configures; nothing here is a platform-wide key. */
const CHANNEL_SEND_CREDENTIAL: Record<string, string> = {
  slack: "SLACK_BOT_TOKEN",
  discord: "DISCORD_BOT_TOKEN",
  telegram: "TELEGRAM_BOT_TOKEN",
  whatsapp: "WHATSAPP_ACCESS_TOKEN",
};
const CHANNEL_SEND_TIMEOUT_MS = 8_000;
const PROVIDER_JSON_RESPONSE_MAX_BYTES = 16 * 1024;
/** D12.M5.2: a 429 is a definite rejection, so it is retried after the provider's own wait (capped). */
const CHANNEL_RETRY_AFTER_MAX_MS = 30_000;
/** D12.M5.2: 5xx is retried three times (four attempts in total) with exponential backoff and jitter. */
const CHANNEL_SERVER_ERROR_RETRIES = 3;
const CHANNEL_RETRY_BASE_MS = 250;

/** Provider wait from a 429: Telegram/Discord `parameters.retry_after` or `retry_after` in the body (seconds),
 *  else the standard Retry-After header. Returns null when the provider gave no usable wait. */
async function channelRetryAfterMs(response: Response): Promise<number | null> {
  try {
    const payload = await response.clone().json() as { parameters?: { retry_after?: unknown }; retry_after?: unknown };
    const seconds = Number(payload?.parameters?.retry_after ?? payload?.retry_after);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  } catch { /* non-JSON 429 body: fall through to the header */ }
  const header = Number(response.headers.get("retry-after"));
  return Number.isFinite(header) && header >= 0 ? Math.round(header * 1000) : null;
}

/** Sends one chat-provider request with D12.M5.2 retry. A fresh timeout signal is created per attempt.
 *  Thrown errors (timeout, network) are NOT retried here: the provider may already have accepted the
 *  message, so the caller reports the attempt as ambiguous for reconciliation instead of resending. */
async function chatFetch(url: string, init: RequestInit): Promise<Response> {
  let serverErrors = 0;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS) });
    if (response.status === 429) {
      const waitMs = await channelRetryAfterMs(response);
      if (waitMs === null || waitMs > CHANNEL_RETRY_AFTER_MAX_MS || attempt >= CHANNEL_SERVER_ERROR_RETRIES + 1) return response;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    if (response.status >= 500 && serverErrors < CHANNEL_SERVER_ERROR_RETRIES) {
      serverErrors += 1;
      const backoff = CHANNEL_RETRY_BASE_MS * 2 ** (serverErrors - 1);
      await new Promise((resolve) => setTimeout(resolve, backoff + Math.random() * CHANNEL_RETRY_BASE_MS));
      continue;
    }
    return response;
  }
}

async function readProviderJson<T>(response: Response): Promise<T | null> {
  try {
    return JSON.parse(await readBoundedResponseText(response, PROVIDER_JSON_RESPONSE_MAX_BYTES)) as T;
  } catch {
    return null;
  }
}

function safeErrorName(error: unknown): string {
  return error instanceof Error ? error.name.slice(0, 80) : "UnknownError";
}

function safeProviderReceiptId(value: unknown): string | undefined {
  const candidate = typeof value === "string" || typeof value === "number" ? String(value) : "";
  return /^[A-Za-z0-9._:=+\/-]{1,128}$/.test(candidate) ? candidate : undefined;
}

/** Sign the Credentials worker's short-lived v3 resolver token for this Space. The generic
 * internal-worker token is intentionally not accepted by the plaintext endpoint. */
async function generateCredentialToken(platformSecret: string, tenantId: string, spaceId: string): Promise<string> {
  const agentId = "notifications-channel-reply";
  if (![tenantId, spaceId, agentId].every((value) => /^[A-Za-z0-9_-]{1,128}$/.test(value))) {
    throw new Error("invalid_credential_token_scope");
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(platformSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(`${tenantId}:${spaceId}:${agentId}::${timestamp}`)
  );
  const hex = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},aid=${agentId},tid=${tenantId},v3=${hex}`;
}

/**
 * Read a space's own channel credential out of the vault.
 *
 * Resolved at send time rather than cached: a rotated token has to take effect immediately, and a
 * reply is already a non-hot path. Returns null (never throws) so a missing credential degrades to
 * an honest delivered:false instead of failing the caller's whole run.
 */
async function resolveChannelCredential(
  env: NotificationsEnv,
  tenantId: string,
  spaceId: string,
  name: string
): Promise<string | null> {
  if (!env.CREDENTIALS_WORKER || !env.PLATFORM_SECRET || !spaceId) return null;
  try {
    const token = await generateCredentialToken(env.PLATFORM_SECRET, tenantId, spaceId);
    const resp = await traced(env.CREDENTIALS_WORKER).fetch(await upgradeInternalRequest(new Request(
      `http://credentials-worker/v1/internal/spaces/${spaceId}/credentials/${encodeURIComponent(name)}/plaintext`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": tenantId,
          "x-naelao-credential-token": token,
        },
        body: "{}",
      }
    ), env.PLATFORM_SECRET));
    if (!resp.ok) return null;
    const { value } = await readBoundedResponseJson<{ value?: unknown }>(resp, 16 * 1024);
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function resolveExtensionChannelCredential(env: NotificationsEnv, input: { tenantId: string; spaceId: string; channel: string; installationId: string; connectionId: string }): Promise<string | null> {
  const row = await env.PLATFORM_DB.prepare(`SELECT credential_name FROM extension_provider_connections
    WHERE tenant_id=? AND space_id=? AND provider=? AND installation_id=? AND connection_id=? AND status='active'`)
    .bind(input.tenantId, input.spaceId, input.channel, input.installationId, input.connectionId).first<{ credential_name: string }>();
  return row ? resolveChannelCredential(env, input.tenantId, input.spaceId, row.credential_name) : null;
}

async function resolveExtensionWhatsAppPhoneId(env: NotificationsEnv, input: { tenantId: string; spaceId: string; installationId: string; connectionId: string }): Promise<string | null> {
  const row = await env.PLATFORM_DB.prepare(`SELECT account_id FROM extension_provider_connections
    WHERE tenant_id=? AND space_id=? AND provider='whatsapp' AND installation_id=? AND connection_id=? AND status='active'`)
    .bind(input.tenantId, input.spaceId, input.installationId, input.connectionId).first<{ account_id: string }>();
  return row?.account_id ?? null;
}

async function markExtensionConnectionError(env: NotificationsEnv, input: { tenantId: string; spaceId: string; installationId: string; connectionId: string }): Promise<void> {
  const now = new Date().toISOString();
  await env.PLATFORM_DB.prepare(`UPDATE extension_provider_connections SET status='error',updated_at=?
    WHERE tenant_id=? AND space_id=? AND installation_id=? AND connection_id=? AND status='active'`)
    .bind(now, input.tenantId, input.spaceId, input.installationId, input.connectionId).run();
}

async function resolveBotTelegramToken(env: NotificationsEnv, tenantId: string, spaceId: string, botId: string): Promise<string | null> {
  const row = await env.PLATFORM_DB.prepare("SELECT credential_name FROM bot_telegram_connections WHERE bot_id=? AND tenant_id=? AND space_id=?")
    .bind(botId, tenantId, spaceId).first<{ credential_name: string }>();
  return row ? resolveChannelCredential(env, tenantId, spaceId, row.credential_name) : null;
}

/** One reply, out to a chat channel. Returns why it didn't go rather than throwing. */
type ChatSendOptions = { voice?: { base64: string; filename: string } | undefined; photo?: { base64: string; filename: string } | undefined; channel: string; tenantId: string; spaceId: string; to: string; message: string; actions?: Array<{ id: string; label: string }> | undefined; installationId?: string; providerConnectionId?: string; threadTs?: string; messageThreadId?: number; replyToMessageId?: number };

/** D12.M5.1: every chat channel with a provider length limit sends its text in ordered parts within that limit.
 *  Buttons go on the last part. A failed part stops the sequence and reports how many parts were already accepted. */
async function sendChatMessage(env: NotificationsEnv, opts: ChatSendOptions): Promise<{ delivered: boolean; reason?: string; status?: number; providerReceiptId?: string }> {
  if (opts.photo || opts.voice || !(opts.channel in CHANNEL_MAX_LENGTH)) return sendChatMessageOnce(env, opts);
  // WhatsApp and Slack write bold with one asterisk. Telegram is formatted by telegramText.
  if (opts.channel === "whatsapp" || opts.channel === "slack") opts = { ...opts, message: toWhatsAppFormat(opts.message) };
  const parts = splitForChannel(opts.message, opts.channel as OutboundChannel);
  if (parts.length <= 1) return sendChatMessageOnce(env, { ...opts, message: parts[0] ?? opts.message });
  let last: Awaited<ReturnType<typeof sendChatMessageOnce>> = { delivered: false, reason: "no parts" };
  for (let index = 0; index < parts.length; index++) {
    const result = await sendChatMessageOnce(env, { ...opts, message: parts[index]!, actions: index === parts.length - 1 ? opts.actions : undefined });
    if (!result.delivered) return index === 0 ? result : { ...result, reason: `${result.reason ?? "send failed"}; ${index} of ${parts.length} parts already delivered` };
    last = result;
  }
  return last;
}

async function sendChatMessageOnce(
  env: NotificationsEnv,
  opts: ChatSendOptions
): Promise<{ delivered: boolean; reason?: string; status?: number; providerReceiptId?: string }> {
  const { channel, to, message } = opts;
  if ((opts.photo || opts.voice) && channel !== "telegram") return { delivered: false, reason: `no file path for channel '${channel}'` };
  const actions = opts.actions?.filter(action => /^(?:review:[a-zA-Z0-9_-]{1,48}|ad_[a-f0-9]{48})$/.test(action.id) && typeof action.label === "string" && action.label.length > 0 && action.label.length <= 20).slice(0, 3) ?? [];
  const credName = CHANNEL_SEND_CREDENTIAL[channel];
  if (!credName) return { delivered: false, reason: `no send path for channel '${channel}'` };
  if (!to) return { delivered: false, reason: "missing recipient" };
  if (await isSpaceNetworkEgressDenied(env.PLATFORM_DB, opts.spaceId)) {
    return { delivered: false, reason: "air_gapped_space_blocks_network_egress" };
  }

  // A business that PAIRED a channel (scanned a code against Naelao's own app) has no per-space
  // token of its own — the platform app owns the connection. Falling back to the platform token
  // is what makes a paired channel able to REPLY at all; without it, inbound would work and every
  // answer would silently go nowhere.
  // Twilio-backed WhatsApp authenticates with an account SID + auth token rather than a single
  // credential, so it is resolved separately — and BEFORE the gate below, which would otherwise
  // reject a perfectly working channel for lacking a Meta token it does not use.
  // D12.M5.3: Meta only takes a free-form message within 24 hours of the person's last one. A person
  // never recorded is left to the provider's own rule.
  if (channel === "whatsapp") {
    const last = await env.PLATFORM_DB.prepare("SELECT received_at FROM whatsapp_last_inbound WHERE space_id = ? AND phone = ?")
      .bind(opts.spaceId, to.replace(/\D/g, "")).first<{ received_at: number }>().catch(() => null);
    if (typeof last?.received_at === "number" && Date.now() / 1000 - last.received_at > 24 * 3600) {
      // The owner is told, once a day per person, so a follow-up never just disappears.
      const phone = to.replace(/\D/g, "");
      const owner = await env.PLATFORM_DB.prepare("SELECT u.preferred_language FROM spaces s JOIN orgs o ON o.id = s.tenant_id JOIN users u ON u.id = COALESCE(s.created_by, o.owner_id) WHERE s.id = ?")
        .bind(opts.spaceId).first<{ preferred_language: string | null }>().catch(() => null);
      await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO notifications (id, tenant_id, user_id, type, title, body, created_at)
        SELECT ?, s.tenant_id, COALESCE(s.created_by, o.owner_id), 'space', ?, ?, datetime('now')
        FROM spaces s JOIN orgs o ON o.id = s.tenant_id WHERE s.id = ? AND s.tenant_id = ?`)
        .bind(`wa-window:${opts.spaceId}:${phone}:${new Date().toISOString().slice(0, 10)}`,
          localizeServerText("A WhatsApp message was not sent", owner?.preferred_language),
          localizeServerText(`The person with the number ending ${phone.slice(-4)} last wrote more than 24 hours ago, so WhatsApp allows only an approved template until they write again.`, owner?.preferred_language),
          opts.spaceId, opts.tenantId).run()
        .catch((error: unknown) => console.warn("[notifications] window notice not saved:", error instanceof Error ? error.message : String(error)));
      return { delivered: false, reason: "whatsapp_window_closed: this person last wrote more than 24 hours ago, so WhatsApp only allows an approved template until they write again" };
    }
  }
  const whatsappTransport = channel === "whatsapp"
    ? await resolveChannelCredential(env, opts.tenantId, opts.spaceId, "WHATSAPP_TRANSPORT")
    : null;
  // Platform Twilio is the easy default. An owner who explicitly configures Meta direct in the
  // channel settings opts that Space out of the platform Twilio sender.
  const viaTwilio = channel === "whatsapp" && whatsappTransport !== "meta" &&
    Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_WHATSAPP_NUMBER);

  const extensionConnectionRequested = Boolean(opts.installationId || opts.providerConnectionId);
  const credential = extensionConnectionRequested
    ? opts.installationId && opts.providerConnectionId
      ? await resolveExtensionChannelCredential(env, { tenantId: opts.tenantId, spaceId: opts.spaceId, channel, installationId: opts.installationId, connectionId: opts.providerConnectionId })
      : null
    : (await resolveChannelCredential(env, opts.tenantId, opts.spaceId, credName)) ?? (env as unknown as Record<string, string | undefined>)[credName] ?? null;
  if (!credential && !viaTwilio && !(channel === "telegram" && /^\d{1,20}:-?\d{1,20}$/.test(to))) {
    return { delivered: false, reason: `${channel} is connected for receiving but has no ${credName} to reply with` };
  }

  // '<bot>:<chat>' is a chat with one Naelao bot's own Telegram bot: its token, and the chat id alone.
  const own = channel === "telegram" && !extensionConnectionRequested ? /^(\d{1,20}):(-?\d{1,20})$/.exec(to) : null;
  const ownToken = own ? await resolveBotTelegramToken(env, opts.tenantId, opts.spaceId, own[1]!) : null;
  if (own && !ownToken) return { delivered: false, reason: "that bot's Telegram is not connected" };
  const cred = ownToken ?? credential ?? "";
  try {
    let resp: Response;
    let providerReceiptId: string | undefined;
    if (channel === "telegram" && opts.photo) {
      const form = new FormData();
      form.set("chat_id", own ? own[2]! : to);
      form.set("caption", message.slice(0, 1024));
      form.set("photo", new Blob([Uint8Array.from(atob(opts.photo.base64), (char) => char.charCodeAt(0))]), opts.photo.filename);
      resp = await chatFetch(`https://api.telegram.org/bot${cred}/sendPhoto`, { method: "POST", body: form, redirect: "manual", signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS) });
    } else if (channel === "telegram" && opts.voice) {
      const form = new FormData();
      form.set("chat_id", own ? own[2]! : to);
      form.set("voice", new Blob([Uint8Array.from(atob(opts.voice.base64), (char) => char.charCodeAt(0))], { type: "audio/mpeg" }), opts.voice.filename);
      resp = await chatFetch(`https://api.telegram.org/bot${cred}/sendVoice`, { method: "POST", body: form, redirect: "manual", signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS) });
    } else if (channel === "telegram") {
      // `to` is the chat id the message came from, not a username.
      resp = await chatFetch(`https://api.telegram.org/bot${cred}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: own ? own[2] : to, ...telegramText(message), link_preview_options: { is_disabled: true }, ...(opts.messageThreadId ? { message_thread_id: opts.messageThreadId } : {}), ...(opts.replyToMessageId ? { reply_parameters: { message_id: opts.replyToMessageId, allow_sending_without_reply: true } } : {}), ...(actions.length ? { reply_markup: { inline_keyboard: [actions.map(action => ({ text: action.label, callback_data: action.id }))] } } : {}) }),
        redirect: "manual",
        signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS),
      });
      if (resp.status === 401 && opts.installationId && opts.providerConnectionId) {
        await markExtensionConnectionError(env, { tenantId: opts.tenantId, spaceId: opts.spaceId, installationId: opts.installationId, connectionId: opts.providerConnectionId });
      }
    } else if (channel === "slack") {
      // No link previews: fetching an address by itself can carry private text out (spec P29.01).
      resp = await chatFetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cred}` },
        body: JSON.stringify({ channel: to, text: message, unfurl_links: false, unfurl_media: false, ...(opts.threadTs ? { thread_ts: opts.threadTs } : {}) }),
        redirect: "manual",
        signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS),
      });
      // Slack answers 200 with ok:false for real failures (bad token, not in channel), so the
      // HTTP status alone would report a silent drop as a success.
      const payload = await readProviderJson<{ ok?: boolean; error?: string; ts?: unknown; message?: { ts?: unknown } }>(resp);
      if (!payload?.ok) {
        if (opts.installationId && opts.providerConnectionId && ["invalid_auth", "token_revoked", "account_inactive", "missing_scope"].includes(payload?.error ?? "")) {
          await markExtensionConnectionError(env, { tenantId: opts.tenantId, spaceId: opts.spaceId, installationId: opts.installationId, connectionId: opts.providerConnectionId });
        }
        return { delivered: false, reason: `slack: ${payload?.error ?? "rejected"}`, status: resp.status };
      }
      providerReceiptId = safeProviderReceiptId(payload?.ts ?? payload?.message?.ts);
    } else if (channel === "discord") {
      resp = await chatFetch(`https://discord.com/api/v10/channels/${encodeURIComponent(to)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bot ${cred}` },
        // 4 is SUPPRESS_EMBEDS: Discord would otherwise fetch every address in the message (spec P29.01).
        body: JSON.stringify({ content: message, flags: 4 }),
        redirect: "manual",
        signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS),
      });
    } else if (viaTwilio) {
      // Twilio transport (see launchpad/channel-pairing.ts): checked FIRST, because when the
      // platform is running WhatsApp through Twilio there is no Meta phone-number id to send
      // through and the Meta branch below would report a configuration error for a channel that
      // is in fact working.
      resp = await chatFetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`,
        },
        body: new URLSearchParams({
          From: `whatsapp:+${(env.TWILIO_WHATSAPP_NUMBER ?? "").replace(/^\+/, "")}`,
          To: `whatsapp:+${to.replace(/^\+/, "")}`,
          // D12.M5.2: Twilio reports delivered/read/failed to the number's own webhook address, which it signs.
          ...(env.PUBLIC_API_URL ? { StatusCallback: `${env.PUBLIC_API_URL}/v1/channels/platform-inbound/whatsapp` } : {}),
          Body: actions.length ? message+"\n"+actions.map(action=>`${action.label}: ${action.id}`).join("\n") : message,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS),
      });
    } else if (channel === "whatsapp") {
      // The Space vault stores Meta's access token and phone-number ID separately. Accept the old
      // `<id>:<token>` format during credential migration so existing Spaces continue sending.
      const colon = cred.indexOf(":");
      const legacyPair = colon > 0 && /^\d{5,32}$/.test(cred.slice(0, colon));
      const accessToken = legacyPair ? cred.slice(colon + 1) : cred;
      const extensionScope = Boolean(opts.installationId || opts.providerConnectionId);
      const phoneNumberId = extensionScope
        ? opts.installationId && opts.providerConnectionId
          ? await resolveExtensionWhatsAppPhoneId(env, { tenantId: opts.tenantId, spaceId: opts.spaceId, installationId: opts.installationId, connectionId: opts.providerConnectionId })
          : null
        : legacyPair
        ? cred.slice(0, colon)
        : (await resolveChannelCredential(env, opts.tenantId, opts.spaceId, "WHATSAPP_PHONE_NUMBER_ID")) ?? env.WHATSAPP_PHONE_NUMBER_ID ?? null;
      const graphVersion = env.WHATSAPP_GRAPH_API_VERSION ?? "v26.0";
      if (!phoneNumberId || !/^\d{5,32}$/.test(phoneNumberId) || !/^v\d+\.\d+$/.test(graphVersion)) {
        return { delivered: false, reason: "whatsapp needs a Meta access token and phone-number ID in the Space channel settings" };
      }
      resp = await chatFetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(actions.length ? { messaging_product: "whatsapp", to, type: "interactive", interactive: {
          type: "button", body: { text: message.slice(0, 1024) }, action: { buttons: actions.map(action => ({ type: "reply", reply: { id: action.id, title: action.label } })) },
        } } : { messaging_product: "whatsapp", to, type: "text", text: { body: message } }),
        redirect: "manual",
        signal: AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS),
      });
      if ((resp.status === 401 || resp.status === 403) && opts.installationId && opts.providerConnectionId) {
        await markExtensionConnectionError(env, { tenantId: opts.tenantId, spaceId: opts.spaceId, installationId: opts.installationId, connectionId: opts.providerConnectionId });
      }
    } else {
      return { delivered: false, reason: `no send path for channel '${channel}'` };
    }

    if (!resp.ok) return { delivered: false, reason: `${channel} returned ${resp.status}`, status: resp.status };
    if (channel === "telegram") {
      const payload = await readProviderJson<{ ok?: boolean; result?: { message_id?: unknown } }>(resp);
      if (!payload?.ok) return { delivered: false, reason: "telegram rejected the message", status: resp.status };
      providerReceiptId = safeProviderReceiptId(payload.result?.message_id);
    } else if (channel === "discord") {
      const payload = await readProviderJson<{ id?: unknown }>(resp);
      providerReceiptId = safeProviderReceiptId(payload?.id);
    } else if (channel === "whatsapp" && !viaTwilio) {
      const payload = await readProviderJson<{ messages?: Array<{ id?: unknown }> }>(resp);
      providerReceiptId = safeProviderReceiptId(payload?.messages?.[0]?.id);
    } else if (channel === "whatsapp" && viaTwilio) {
      const payload = await readProviderJson<{ sid?: unknown }>(resp);
      providerReceiptId = safeProviderReceiptId(payload?.sid);
    }
    return { delivered: true, ...(providerReceiptId ? { providerReceiptId } : {}) };
  } catch {
    return { delivered: false, reason: `${channel} send failed` };
  }
}

function validateEnv(env: NotificationsEnv): void {
  if (!selectEmailProvider(env)) console.error("[notifications] no email provider configured (EMAIL binding or RESEND_API_KEY); email sends will fail");
  if (!env.WEBHOOK_SIGNING_SECRET) throw new Error("Missing required secret: WEBHOOK_SIGNING_SECRET");
}

// ── Queue message type ────────────────────────────────────────────────────────

interface NotificationMessage {
  type: "email" | "in_app" | "webhook" | "push" | "web_push";
  tenantId: string;
  /** Stable caller-supplied identity for idempotent notification retries. */
  notificationId?: string;
  /** Billing dunning scope; used only to persist non-PII delivery attempt outcomes. */
  subscriptionScope?: "platform_subscription" | "product_user_subscription";
  /** Exact Product-user scope for self-service status; never supplied by a browser caller. */
  productId?: string;
  endUserId?: string;
  subscriptionProvider?: "lemon_squeezy" | "whop";
  providerSubscriptionId?: string;
  providerUpdatedAt?: string | null;
  userId?: string;
  spaceId?: string;
  email?: string;
  replyTo?: string;
  subject?: string;
  html?: string;
  templateId?: string;
  data?: Record<string, unknown>;
  webhookUrl?: string;
  // For push notifications
  title?: string;
  body?: string;
  deviceToken?: string; // explicit token (optional — can also look up via SpaceDO)
  /** web_push alert kind for the user's notification preferences (optional). */
  alertKind?: string;
}

type NotificationDeliveryOutcome = "provider_accepted" | "provider_rejected" | "attempt_ambiguous" | "not_sent" | "dead_lettered" | "persisted";
type NotificationDeliveryProvider = "resend" | "cloudflare_email" | "internal" | "webhook" | "apns" | "web_push"
  | "slack" | "discord" | "whatsapp" | "telegram" | "fcm" | "other";
function emailProviderLabel(env: NotificationsEnv): NotificationDeliveryProvider {
  return selectEmailProvider(env) === "resend" ? "resend" : "cloudflare_email";
}
function notificationProvider(type: NotificationMessage["type"], env?: NotificationsEnv): NotificationDeliveryProvider {
  return type === "email" ? (env ? emailProviderLabel(env) : "cloudflare_email") : type === "in_app" ? "internal" : type === "push" ? "apns" : type;
}

/** Durable, non-PII status for general notification channels. Dunning provider attempts remain in
 * their existing scoped ledger; this table adds only its terminal queue dead-letter state. A status
 * write failure never causes an already accepted external notification to be sent a second time. */
async function recordNotificationDeliveryAttempt(
  env: NotificationsEnv,
  message: NotificationMessage,
  notificationId: string,
  provider: NotificationDeliveryProvider,
  outcome: NotificationDeliveryOutcome,
  queueAttempts: number,
  details: { httpStatus?: number; providerReceiptId?: string; failureCode?: string; channel?: string } = {},
): Promise<boolean> {
  if ((message.subscriptionScope && outcome !== "dead_lettered") || !/^[A-Za-z0-9_-]{1,128}$/.test(message.tenantId)
    || !/^[A-Za-z0-9._:-]{1,200}$/.test(notificationId)) return false;
  const now = new Date().toISOString();
  const receipt = details.providerReceiptId && /^[A-Za-z0-9._:=+\/-]{1,128}$/.test(details.providerReceiptId)
    ? details.providerReceiptId : null;
  const channel = details.channel && /^[a-z0-9_-]{1,32}$/.test(details.channel)
    ? details.channel : message.type;
  const failureCode = details.failureCode && /^[a-z0-9_-]{1,80}$/i.test(details.failureCode)
    ? details.failureCode : null;
  try {
    await env.PLATFORM_DB.prepare(`INSERT INTO notification_delivery_attempts (
        tenant_id,notification_id,channel,provider,outcome,attempt_count,queue_attempts,
        last_http_status,provider_receipt_id,failure_code,first_attempt_at,last_attempt_at,accepted_at,updated_at
      ) VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,notification_id,channel,provider) DO UPDATE SET
        outcome=CASE WHEN notification_delivery_attempts.outcome IN ('provider_accepted','persisted')
          THEN notification_delivery_attempts.outcome ELSE excluded.outcome END,
        attempt_count=notification_delivery_attempts.attempt_count+1,
        queue_attempts=excluded.queue_attempts,last_http_status=excluded.last_http_status,
        provider_receipt_id=COALESCE(excluded.provider_receipt_id,notification_delivery_attempts.provider_receipt_id),
        failure_code=CASE WHEN notification_delivery_attempts.outcome IN ('provider_accepted','persisted')
          THEN notification_delivery_attempts.failure_code ELSE excluded.failure_code END,
        last_attempt_at=excluded.last_attempt_at,
        accepted_at=COALESCE(notification_delivery_attempts.accepted_at,excluded.accepted_at),updated_at=excluded.updated_at`)
      .bind(message.tenantId, notificationId, channel, provider, outcome,
        Math.max(1, Number.isSafeInteger(queueAttempts) ? queueAttempts : 1), details.httpStatus ?? null, receipt,
        failureCode, now, now, outcome === "provider_accepted" || outcome === "persisted" ? now : null, now)
      .run();
    return true;
  } catch (error) {
    console.warn("[notifications/queue] delivery outcome persistence unavailable", safeErrorName(error));
    return false;
  }
}

// ── G-P11: APNs JWT generation with correct DER→P1363 ECDSA conversion ──────
// Web Crypto returns DER-encoded ECDSA signatures. APNs requires raw P1363
// format: R || S (two 32-byte big-endian integers, 64 bytes total).

function derToP1363(derBuf: ArrayBuffer, coordSize = 32): Uint8Array {
  const der = new Uint8Array(derBuf);
  // DER SEQUENCE: 0x30 <len> 0x02 <rLen> <r> 0x02 <sLen> <s>
  let offset = 0;
  if (der[offset++] !== 0x30) throw new Error("APNs DER: expected SEQUENCE");
  // Skip length bytes (may be 1 or 2 bytes)
  const seqLenByte = der[offset++];
  if (seqLenByte === undefined) throw new Error("APNs DER: truncated");
  if (seqLenByte > 0x80) offset += seqLenByte & 0x7f; // long form length

  // Parse R INTEGER
  if (der[offset++] !== 0x02) throw new Error("APNs DER: expected INTEGER for R");
  const rLen = der[offset++] ?? 0;
  const rBytes = der.slice(offset, offset + rLen);
  offset += rLen;

  // Parse S INTEGER
  if (der[offset++] !== 0x02) throw new Error("APNs DER: expected INTEGER for S");
  const sLen = der[offset++] ?? 0;
  const sBytes = der.slice(offset, offset + sLen);

  // Strip leading 0x00 padding (added to indicate positive integer) and left-pad to coordSize
  const p1363 = new Uint8Array(coordSize * 2);
  const rTrimmed = rBytes[0] === 0x00 ? rBytes.slice(1) : rBytes;
  const sTrimmed = sBytes[0] === 0x00 ? sBytes.slice(1) : sBytes;
  p1363.set(rTrimmed, coordSize - rTrimmed.length);
  p1363.set(sTrimmed, coordSize * 2 - sTrimmed.length);
  return p1363;
}

function base64url(buf: Uint8Array): string {
  return btoa(String.fromCharCode(...buf))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function generateApnsJwt(env: NotificationsEnv): Promise<string> {
  // APNs JWT: header.payload signed with ES256 using APNS_PRIVATE_KEY (PEM/base64)
  const header = base64url(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID ?? "" })));
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ iss: env.APNS_TEAM_ID ?? "", iat: Math.floor(Date.now() / 1000) })));
  const signingInput = `${header}.${payload}`;

  // Import ECDSA P-256 key from base64-encoded raw PKCS8
  const keyBytes = Uint8Array.from(atob(env.APNS_PRIVATE_KEY_BASE64 ?? ""), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  // Sign and convert DER→P1363 (G-P11: the critical fix)
  const derSig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(signingInput)
  );
  const p1363Sig = derToP1363(derSig, 32); // 64 bytes total
  return `${signingInput}.${base64url(p1363Sig)}`;
}

// ── G-P12: sendPush with properly scoped env (no undefined spaceDO) ──────────
async function sendApnsPush(
  env: NotificationsEnv,
  deviceToken: string,
  title: string,
  body: string
): Promise<void> {
  if (!/^[A-Fa-f0-9]{64}$/.test(deviceToken)) throw new Error("APNs device token is invalid");
  const host = env.APNS_HOST ?? "api.push.apple.com";
  if (host !== "api.push.apple.com" && host !== "api.sandbox.push.apple.com") {
    throw new Error("APNs host is not an approved Apple endpoint");
  }
  const jwt = await generateApnsJwt(env);
  const payload = JSON.stringify({
    aps: { alert: { title, body }, sound: "default" },
  });

  const url = `https://${host}/3/device/${deviceToken}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `bearer ${jwt}`,
      "apns-topic": env.APNS_BUNDLE_ID ?? "",
      "content-type": "application/json",
    },
    body: payload,
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    const errBody = (await readBoundedResponseText(res, 8 * 1024).catch(() => "")).slice(0, 300);
    throw new Error(`APNs push failed: ${res.status} ${errBody}`);
  }
}

async function sendBrowserPush(env: NotificationsEnv, msg: NotificationMessage): Promise<number> {
  if (!msg.userId) throw new Error("browser push requires a userId");
  if (!env.WEB_PUSH_VAPID_PUBLIC_KEY || !env.WEB_PUSH_VAPID_PRIVATE_KEY) throw new Error("Web Push is not configured");
  const rows = await env.PLATFORM_DB.prepare(
    "SELECT endpoint_hash, encrypted_subscription FROM web_push_subscriptions WHERE tenant_id = ? AND user_id = ?"
  ).bind(msg.tenantId, msg.userId).all<{ endpoint_hash: string; encrypted_subscription: string }>();
  if (!rows.results.length) return 0;
  const language = await recipientLanguage(env.PLATFORM_DB, { userId: msg.userId });
  const payload = {
    title: localizeServerText(msg.title ?? "Naelao notification", language).slice(0, 120),
    body: localizeServerText(msg.body ?? "You have an update.", language).slice(0, 500),
    url: pushTargetPath(msg.alertKind, msg.notificationId),
  };
  const stale: string[] = [];
  for (const row of rows.results) {
    try {
      const subscription = await decryptSubscription(row.encrypted_subscription, env.PLATFORM_SECRET ?? "");
      const status = await deliverWebPush(subscription, payload, {
        publicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY,
        privateKey: env.WEB_PUSH_VAPID_PRIVATE_KEY,
        subject: env.WEB_PUSH_VAPID_SUBJECT ?? "mailto:support@naelao.com",
      });
      if (status === 404 || status === 410) stale.push(row.endpoint_hash);
      else if (status >= 400) throw new Error(`Web Push service returned HTTP ${status}`);
    } catch (error) {
      console.error("[notifications/queue] Web Push delivery failed", error);
      throw error;
    }
  }
  for (const hash of stale) {
    await env.PLATFORM_DB.prepare("DELETE FROM web_push_subscriptions WHERE endpoint_hash = ? AND tenant_id = ? AND user_id = ?")
      .bind(hash, msg.tenantId, msg.userId).run();
  }
  return rows.results.length - stale.length;
}

// ── HMAC helper ───────────────────────────────────────────────────────────────

async function hmacSha256Hex(message: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", keyMaterial, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ── Email template loader ─────────────────────────────────────────────────────

async function loadEmailTemplate(
  db: D1Database,
  templateId: string,
  tenantId: string
): Promise<{ subject: string; html: string } | null> {
  const row = await db
    .prepare(
      "SELECT subject, html FROM email_templates WHERE id = ? AND tenant_id = ? LIMIT 1"
    )
    .bind(templateId, tenantId)
    .first<{ subject: string; html: string }>();
  return row ?? null;
}

// ── Shared email send (used by both the async queue consumer and the synchronous
// /internal/notify HTTP route — same Resend call + same D1 audit row, one implementation). ──
/** Most callers of `sendEmailNow` (verify-email, reset-password, approval-request notices, the
 *  `business-email`/`notifications` prebuilts) build a plain-text message and hand it in as
 *  `html` — this field has always been sent to Resend verbatim, so a real multi-paragraph message
 *  with `\n\n` line breaks arrived as one unbroken run-on paragraph (newlines carry no meaning in
 *  HTML). Found live while diagnosing a "the verify-email link never arrives" report: Resend's
 *  own delivery tracking showed the send WAS accepted and delivered, so the actual bug was
 *  downstream of transport — this is the one, real, fixable defect on that path (the rest is
 *  `onboarding@resend.dev` sandbox-domain deliverability, a known, already-documented limitation
 *  above, not something this function can fix). Only touches content that doesn't already look
 *  like real markup, so an actual HTML template (loaded below) is left untouched. */
function plainTextToHtml(text: string): string {
  if (/<[a-z][\s\S]*>/i.test(text)) return text;
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped.replace(/\n/g, "<br>");
}

async function recordDunningProviderAttempt(
  env: NotificationsEnv,
  input: {
    tenantId: string;
    notificationId: string | undefined;
    subscriptionScope: NotificationMessage["subscriptionScope"];
    productId?: string | undefined;
    endUserId?: string | undefined;
    subscriptionProvider?: NotificationMessage["subscriptionProvider"] | undefined;
    providerSubscriptionId?: string | undefined;
    outcome: "provider_accepted" | "provider_rejected" | "attempt_ambiguous";
    httpStatus?: number;
    providerReceiptId?: string;
  },
): Promise<void> {
  if (!input.subscriptionScope || !/^[A-Za-z0-9_-]{1,128}$/.test(input.tenantId)
    || !input.notificationId || !/^dunning-[a-f0-9]{64}$/.test(input.notificationId)) return;
  const hasPlatformProviderReference = input.subscriptionProvider !== undefined || input.providerSubscriptionId !== undefined;
  const validPlatformProviderReference = input.subscriptionProvider !== undefined
    && (input.subscriptionProvider === "lemon_squeezy" || input.subscriptionProvider === "whop")
    && !!input.providerSubscriptionId && /^[A-Za-z0-9._:-]{1,200}$/.test(input.providerSubscriptionId);
  const platformScope = input.subscriptionScope === "platform_subscription"
    && !input.productId && !input.endUserId
    && (!hasPlatformProviderReference || validPlatformProviderReference);
  const productScope = input.subscriptionScope === "product_user_subscription"
    && !!input.productId && /^[A-Za-z0-9_-]{1,128}$/.test(input.productId)
    && !!input.endUserId && /^[A-Za-z0-9_-]{1,128}$/.test(input.endUserId)
    && !!input.subscriptionProvider
    && (input.subscriptionProvider === "lemon_squeezy" || input.subscriptionProvider === "whop")
    && !!input.providerSubscriptionId && /^[A-Za-z0-9._:-]{1,200}$/.test(input.providerSubscriptionId);
  if (!platformScope && !productScope) return;
  const now = new Date().toISOString();
  const insert = `INSERT INTO dunning_notification_attempts (
      tenant_id, notification_id, subscription_scope, provider, provider_outcome, attempt_count,
      last_http_status, provider_receipt_id, first_attempt_at, last_attempt_at, accepted_at, updated_at,
      product_id, end_user_id, subscription_provider, provider_subscription_id
    )`;
  const values = `
    ON CONFLICT(tenant_id, notification_id) DO UPDATE SET
      provider_outcome=excluded.provider_outcome,
      attempt_count=dunning_notification_attempts.attempt_count+1,
      last_http_status=excluded.last_http_status,
      provider_receipt_id=COALESCE(excluded.provider_receipt_id, dunning_notification_attempts.provider_receipt_id),
      last_attempt_at=excluded.last_attempt_at,
      accepted_at=COALESCE(dunning_notification_attempts.accepted_at, excluded.accepted_at),
      updated_at=excluded.updated_at
    WHERE dunning_notification_attempts.subscription_scope=excluded.subscription_scope
      AND dunning_notification_attempts.product_id IS excluded.product_id
      AND dunning_notification_attempts.end_user_id IS excluded.end_user_id
      AND dunning_notification_attempts.subscription_provider IS excluded.subscription_provider
      AND dunning_notification_attempts.provider_subscription_id IS excluded.provider_subscription_id`;
  const baseArgs = [
      input.tenantId,
      input.notificationId,
      input.subscriptionScope,
      input.outcome,
      input.httpStatus ?? null,
      input.providerReceiptId ?? null,
      now,
      now,
      input.outcome === "provider_accepted" ? now : null,
      now,
  ];
  if (platformScope) {
    await env.PLATFORM_DB.prepare(`${insert} VALUES (?, ?, ?, 'resend', ?, 1, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)${values}`)
      .bind(...baseArgs).run();
    return;
  }
  await env.PLATFORM_DB.prepare(`${insert} SELECT ?, ?, ?, 'resend', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE EXISTS (
      SELECT 1 FROM products p
      JOIN product_end_users u ON u.product_space_id=p.id
      JOIN product_user_subscriptions s ON s.product_id=p.id AND s.end_user_id=u.end_user_id
      WHERE p.id=? AND p.tenant_id=? AND p.status='active'
        AND u.end_user_id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL
        AND s.provider=? AND s.provider_subscription_id=?
    )${values}`)
    .bind(...baseArgs, input.productId!, input.endUserId!, input.subscriptionProvider!, input.providerSubscriptionId!,
      input.productId!, input.tenantId, input.endUserId!, input.subscriptionProvider!, input.providerSubscriptionId!).run();
}

/** A Product-user dunning email can sit in the queue after its subscription is recovered,
 * replaced, deleted, or its verified email changes. Recheck the exact subscription and current
 * verified recipient immediately before the external send; stale work is acknowledged without
 * contacting an obsolete address. */
async function isCurrentProductDunningEmail(env: NotificationsEnv, message: NotificationMessage): Promise<boolean> {
  if (message.subscriptionScope !== "product_user_subscription" || message.type !== "email"
      || !message.productId || !/^[A-Za-z0-9_-]{1,128}$/.test(message.productId)
      || !message.endUserId || !/^[A-Za-z0-9_-]{1,128}$/.test(message.endUserId)
      || !message.subscriptionProvider || !message.providerSubscriptionId
      || !/^[A-Za-z0-9._:-]{1,200}$/.test(message.providerSubscriptionId)
      || !message.email) return false;
  const account = await env.PLATFORM_DB.prepare(`
    SELECT u.email,u.email_verified_at,s.provider_event_at
    FROM product_user_subscriptions s
    JOIN products p ON p.id=s.product_id AND p.status='active'
    JOIN product_end_users u ON u.product_space_id=p.id AND u.end_user_id=s.end_user_id
    JOIN orgs o ON o.id=p.tenant_id AND o.status='active'
    WHERE p.id=? AND p.tenant_id=? AND u.end_user_id=?
      AND u.deleted_at IS NULL AND u.suspended_at IS NULL
      AND s.provider=? AND s.provider_subscription_id=? AND s.status='past_due'
  `).bind(message.productId, message.tenantId, message.endUserId, message.subscriptionProvider, message.providerSubscriptionId)
    .first<{ email: string | null; email_verified_at: string | null; provider_event_at: string | null }>();
  if (!account || !account.email || !account.email_verified_at || account.email !== message.email) return false;
  return !message.providerUpdatedAt || account.provider_event_at === message.providerUpdatedAt;
}

/** An in-app Product-user notice is independent of email verification, but still requires the
 * exact active Product user and current past-due subscription immediately before persistence. */
async function isCurrentProductDunningInbox(env: NotificationsEnv, message: NotificationMessage): Promise<boolean> {
  if (message.subscriptionScope !== "product_user_subscription" || message.type !== "in_app"
      || !message.productId || !/^[A-Za-z0-9_-]{1,128}$/.test(message.productId)
      || !message.endUserId || !/^[A-Za-z0-9_-]{1,128}$/.test(message.endUserId)
      || !message.subscriptionProvider || !message.providerSubscriptionId
      || !/^[A-Za-z0-9._:-]{1,200}$/.test(message.providerSubscriptionId)
      || (message.providerUpdatedAt != null && !Number.isFinite(Date.parse(message.providerUpdatedAt)))) return false;
  const account = await env.PLATFORM_DB.prepare(`
    SELECT s.status,s.provider_event_at
    FROM product_user_subscriptions s
    JOIN products p ON p.id=s.product_id AND p.status='active' AND p.tenant_id=?
    JOIN orgs o ON o.id=p.tenant_id AND o.status='active'
    JOIN product_end_users u ON u.product_space_id=p.id AND u.end_user_id=s.end_user_id
    WHERE p.id=? AND u.end_user_id=? AND u.deleted_at IS NULL
      AND u.suspended_at IS NULL AND u.erasure_started_at IS NULL
      AND s.provider=? AND s.provider_subscription_id=?
  `).bind(message.tenantId, message.productId, message.endUserId,
    message.subscriptionProvider, message.providerSubscriptionId)
    .first<{ status: string; provider_event_at: string | null }>();
  return Boolean(account && account.status === "past_due"
    && (!message.providerUpdatedAt || !account.provider_event_at || account.provider_event_at === message.providerUpdatedAt));
}

async function persistProductUserInboxNotification(
  env: NotificationsEnv,
  message: NotificationMessage,
  notificationId: string,
): Promise<"persisted" | "stale"> {
  if (!env.SPACES_WORKER || !env.PLATFORM_SECRET || !message.productId || !message.endUserId
      || !message.subscriptionProvider || !message.providerSubscriptionId) throw new Error("product_user_inbox_bridge_unavailable");
  if (message.subject !== "Payment needs attention"
      || message.data?.kind !== "billing_payment_failed"
      || message.data?.body !== "A payment for your product subscription failed. Sign in to review your current plan status and payment options.")
    throw new Error("product_user_inbox_message_invalid");
  const token = await mintInternalToken(env.PLATFORM_SECRET, message.tenantId);
  const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request("http://spaces-worker/internal/product-user-inbox-notifications", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": message.tenantId, "x-naelao-internal-token": token },
    body: JSON.stringify({
      product_id: message.productId,
      end_user_id: message.endUserId,
      provider: message.subscriptionProvider,
      provider_subscription_id: message.providerSubscriptionId,
      provider_updated_at: message.providerUpdatedAt ?? null,
      notification_id: notificationId,
      title: message.subject,
      body: message.data.body,
    }),
  }), env.PLATFORM_SECRET));
  if (response.status === 204) return "stale";
  if (!response.ok) throw new Error(`product_user_inbox_bridge_${response.status}`);
  return "persisted";
}

/** A platform dunning message can wait in the notification queue after subscription recovery,
 * owner transfer, admin removal, or an email change. Recheck exact current authority and billing
 * state immediately before sending, just as the Product-user path does. */
async function isCurrentPlatformDunningEmail(env: NotificationsEnv, message: NotificationMessage): Promise<boolean> {
  if (message.subscriptionScope !== "platform_subscription" || message.type !== "email"
      || message.productId !== undefined || message.endUserId !== undefined
      || !message.userId || !/^[A-Za-z0-9_-]{1,128}$/.test(message.userId)
      || !message.email || !message.subscriptionProvider
      || !["lemon_squeezy", "whop"].includes(message.subscriptionProvider)
      || !message.providerSubscriptionId || !/^[A-Za-z0-9._:-]{1,200}$/.test(message.providerSubscriptionId)
      || (message.providerUpdatedAt != null && !Number.isFinite(Date.parse(message.providerUpdatedAt)))) return false;
  const subscriptionColumn = message.subscriptionProvider === "whop" ? "whop_subscription_id" : "ls_subscription_id";
  const account = await env.PLATFORM_DB.prepare(`
    SELECT u.id
    FROM orgs o
    JOIN users u ON u.id=? AND u.status='active' AND u.email=?
    JOIN subscriptions s ON s.org_id=o.id AND s.status='past_due'
      AND s.billing_provider=? AND s.${subscriptionColumn}=?
    LEFT JOIN org_members m ON m.org_id=o.id AND m.user_id=u.id
    WHERE o.id=? AND o.status='active'
      AND (u.id=o.owner_id OR (m.joined_at IS NOT NULL AND m.role IN ('owner','admin')))
      AND (? IS NULL OR s.provider_event_at=?)
  `).bind(message.userId, message.email, message.subscriptionProvider, message.providerSubscriptionId,
    message.tenantId, message.providerUpdatedAt ?? null, message.providerUpdatedAt ?? null)
    .first<{ id: string }>();
  return Boolean(account?.id);
}

async function sendEmailNow(
  env: NotificationsEnv,
  msg: Pick<NotificationMessage, "tenantId" | "userId" | "email" | "subject" | "html" | "templateId" | "replyTo" | "subscriptionScope" | "productId" | "endUserId" | "subscriptionProvider" | "providerSubscriptionId">
    & { headers?: Record<string, string> },
  notificationId?: string
): Promise<{ ok: boolean; status?: number; from?: string; providerReceiptId?: string }> {
  let subject = msg.subject ?? "(no subject)";
  let html = msg.html ?? "";

  if (msg.templateId) {
    const tmpl = await loadEmailTemplate(env.PLATFORM_DB, msg.templateId, msg.tenantId);
    if (tmpl) {
      subject = tmpl.subject;
      html = tmpl.html;
    }
  }

  if (!msg.email) return { ok: false };
  const language = await recipientLanguage(env.PLATFORM_DB, { userId: msg.userId ?? msg.endUserId, email: msg.email });
  subject = localizeServerText(subject, language);
  html = plainTextToHtml(localizeServerText(html, language));
  const provider = selectEmailProvider(env);
  let from: string;
  let status: number;
  let providerReceiptId: string | undefined;
  const failure = async (outcome: "attempt_ambiguous" | "provider_rejected", httpStatus?: number) => recordDunningProviderAttempt(env, {
    tenantId: msg.tenantId,
    notificationId,
    subscriptionScope: msg.subscriptionScope,
    productId: msg.productId,
    endUserId: msg.endUserId,
    subscriptionProvider: msg.subscriptionProvider,
    providerSubscriptionId: msg.providerSubscriptionId,
    outcome,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });

  if (provider === "cloudflare_email") {
    const payload = buildCloudflareEmail(env, { to: msg.email, replyTo: msg.replyTo, subject, html, headers: msg.headers });
    from = typeof payload.from === "string" ? payload.from : payload.from.email;
    let result: Awaited<ReturnType<typeof sendViaCloudflareEmail>>;
    try {
      result = await sendViaCloudflareEmail(env.EMAIL!, payload);
    } catch (error) {
      await failure("attempt_ambiguous");
      throw error;
    }
    if (!result.ok) {
      await failure("provider_rejected", result.status);
      return { ok: false, status: result.status };
    }
    status = 200;
    providerReceiptId = result.messageId;
  } else if (provider === "resend") {
    from = env.RESEND_FROM_ADDRESS || "onboarding@resend.dev";
    let res: Response;
    try {
      res = await fetch(`${env.RESEND_API_URL ?? "https://api.resend.com"}/emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          ...(notificationId && /^[A-Za-z0-9._:-]{1,200}$/.test(notificationId) ? { "Idempotency-Key": notificationId } : {}),
        },
        body: JSON.stringify({
          from,
          to: msg.email,
          ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
          ...(msg.headers ? { headers: msg.headers } : {}),
          subject,
          html,
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      await failure("attempt_ambiguous");
      throw error;
    }
    if (!res.ok) {
      await failure("provider_rejected", res.status);
      // eslint-disable-next-line no-console -- diagnostic only, Resend never echoes secrets back
      console.error("resend send failed", res.status);
      return { ok: false, status: res.status };
    }
    status = res.status;
    // Resend's HTTP 2xx means the provider accepted the send request, not that the message reached
    // an inbox. Preserve its request receipt when present.
    const providerResponse = await readProviderJson<{ id?: unknown }>(res);
    providerReceiptId = typeof providerResponse?.id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(providerResponse.id)
      ? providerResponse.id
      : undefined;
  } else {
    console.error("[notifications/email] send refused: no email provider configured (EMAIL binding or RESEND_API_KEY)");
    await failure("provider_rejected", 503);
    return { ok: false, status: 503 };
  }
  if (provider === "cloudflare_email") console.log(`[notifications/email] cloudflare email accepted notification=${notificationId ?? "n/a"} message_id=${providerReceiptId ?? "n/a"}`);
  await recordDunningProviderAttempt(env, {
    tenantId: msg.tenantId,
    notificationId,
    subscriptionScope: msg.subscriptionScope,
    productId: msg.productId,
    endUserId: msg.endUserId,
    subscriptionProvider: msg.subscriptionProvider,
    providerSubscriptionId: msg.providerSubscriptionId,
    outcome: "provider_accepted",
    httpStatus: status,
    ...(providerReceiptId ? { providerReceiptId } : {}),
  });

  // Audit row in the `notifications` table (migration 0010: id, tenant_id, user_id NOT NULL,
  // type, title, body, ...) — this previously used columns (`status`, `subject`) that don't
  // exist on that schema and would have failed on every real insert, silently caught by this
  // function's own callers' try/catch. Only recorded when there's a platform user_id to
  // attribute it to (in-app notification list is per-user) — most email sends here go to an
  // external address with no platform user (e.g. a product end user's password reset), which
  // has nothing to attribute an in-app row to.
  if (msg.userId) {
    await env.PLATFORM_DB.prepare(
      `INSERT OR IGNORE INTO notifications (id, tenant_id, user_id, type, title, body, created_at)
       VALUES (?, ?, ?, 'email', ?, ?, datetime('now'))`
    )
      .bind(notificationId ?? crypto.randomUUID(), msg.tenantId, msg.userId, subject, html)
      .run();
  }

  return { ok: true, from, status, ...(providerReceiptId ? { providerReceiptId } : {}) };
}

// ── Queue consumer ────────────────────────────────────────────────────────────

interface DeferredNotification { type: "deferred_notify"; tenantId: string; deliverAfter: string; request: Record<string, unknown> }

/** Queue messages are capped at 128 KB and at a 12 h delay; a longer wait is re-queued when it arrives. */
const MAX_DEFERRED_BYTES = 100_000;
const MAX_QUEUE_DELAY_SECONDS = 43_200;

async function deferNotification(env: NotificationsEnv, tenantId: string, request: Record<string, unknown>, deliverAfter: string): Promise<boolean> {
  if (!env.NOTIFICATIONS_QUEUE || JSON.stringify(request).length > MAX_DEFERRED_BYTES) return false;
  const seconds = Math.ceil((Date.parse(deliverAfter) - Date.now()) / 1000);
  try {
    await tracedQueue(env.NOTIFICATIONS_QUEUE).send({ type: "deferred_notify", tenantId, deliverAfter, request } satisfies DeferredNotification,
      { delaySeconds: Math.min(Math.max(seconds, 0), MAX_QUEUE_DELAY_SECONDS) });
    return true;
  } catch {
    return false;
  }
}

async function handleDeferredNotification(message: Message<DeferredNotification>, env: NotificationsEnv, deadLettered: boolean): Promise<void> {
  const { tenantId, deliverAfter, request } = message.body;
  if (deadLettered) { message.ack(); return; }
  try {
    if (Date.parse(deliverAfter) > Date.now() + 1000) {
      if (!(await deferNotification(env, tenantId, request, deliverAfter))) throw new Error("defer_failed");
      message.ack();
      return;
    }
    // The gate runs again: a mute or a new quiet window set meanwhile is honoured.
    const response = await app.fetch(new Request("http://notifications-worker/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId }, body: JSON.stringify(request),
    }), env);
    await response.body?.cancel().catch(() => undefined);
    // 503 means the outcome ledger could not be reached and nothing was sent.
    if (response.status === 503) message.retry();
    else message.ack();
  } catch (error) {
    console.error("[notifications/queue] deferred notification failed:", error instanceof Error ? error.message : "unknown");
    message.retry();
  }
}

/** D20.M2.2: one attempt at delivering an event to a subscriber's endpoint. */
async function handleEventDelivery(message: Message<WebhookQueueMessage>, env: NotificationsEnv, deadLettered: boolean): Promise<void> {
  const body = message.body;
  try {
    if (deadLettered) {
      await env.PLATFORM_DB.prepare("UPDATE webhook_deliveries SET status = 'failed', next_attempt_at = NULL WHERE id = ?")
        .bind(body.delivery_id).run();
      message.ack();
      return;
    }
    const subscription = await env.PLATFORM_DB.prepare(
      `SELECT s.space_id, s.url, s.created_by_user_id, o.status AS tenant_status FROM webhook_subscriptions s
        JOIN orgs o ON o.id = s.tenant_id WHERE s.id = ? AND s.tenant_id = ?`,
    ).bind(body.subscription_id, body.tenant_id).first<{ space_id: string; url: string; created_by_user_id: string | null; tenant_status: string }>();
    if (!subscription || subscription.tenant_status !== "active" || await isSpaceNetworkEgressDenied(env.PLATFORM_DB, subscription.space_id)) {
      await env.PLATFORM_DB.prepare("UPDATE webhook_deliveries SET status = 'failed', next_attempt_at = NULL WHERE id = ?")
        .bind(body.delivery_id).run();
      message.ack();
      return;
    }
    const outcome = await deliverWebhook(body, env.NOTIFICATIONS_QUEUE as unknown as WebhookQueue, env.PLATFORM_DB,
      webhookSubscriptionLoader(env.PLATFORM_DB, (sealed, tenantId) => openSubscriptionSecret(env.PLATFORM_SECRET ?? "", tenantId, sealed)));
    if (outcome === "disabled" && subscription.created_by_user_id) {
      await tracedQueue(env.NOTIFICATIONS_QUEUE!).send({ type: "in_app", tenantId: body.tenant_id, userId: subscription.created_by_user_id,
        spaceId: subscription.space_id, notificationId: `webhook-disabled:${body.subscription_id}:${new Date().toISOString().slice(0, 10)}`,
        title: "A webhook was switched off", body: `Deliveries to ${subscription.url} failed for three days, so it was switched off.` });
    }
    message.ack();
  } catch (error) {
    console.error("[notifications/queue] event delivery failed:", error instanceof Error ? error.message : "unknown");
    message.retry();
  }
}

export async function queue(
  batch: MessageBatch<NotificationMessage>,
  env: NotificationsEnv
): Promise<void> {
  const deadLetterBatch = typeof batch.queue === "string" && /-dlq(?:-|$)/i.test(batch.queue);
  for (const message of batch.messages) await runWithTrace(entryTrace(message.body), async () => {
    if ((message.body as { type?: string }).type === "webhook_delivery") {
      await handleEventDelivery(message as unknown as Message<WebhookQueueMessage>, env, deadLetterBatch);
      return;
    }
    if ((message.body as { type?: string }).type === "deferred_notify") {
      await handleDeferredNotification(message as unknown as Message<DeferredNotification>, env, deadLetterBatch);
      return;
    }
    const msg = message.body;
    const notificationId = msg.notificationId && /^[A-Za-z0-9._:-]{1,200}$/.test(msg.notificationId)
      ? msg.notificationId
      : `${msg.type === "in_app" ? "in-app" : msg.type}:${message.id}`.slice(0, 200);
    if (deadLetterBatch) {
      await recordNotificationDeliveryAttempt(env, msg, notificationId, notificationProvider(msg.type, env), "dead_lettered", message.attempts, {
        failureCode: "queue_dead_lettered",
      });
      message.ack();
      return;
    }
    try {
      const tenant = msg.tenantId
        ? await env.PLATFORM_DB.prepare("SELECT status FROM orgs WHERE id = ?").bind(msg.tenantId).first<{ status: string }>()
        : null;
      if (tenant?.status !== "active") {
        console.warn(`[notifications/queue] dropped delivery for inactive or unknown tenant ${msg.tenantId || "(missing)"}`);
        await recordNotificationDeliveryAttempt(env, msg, notificationId, notificationProvider(msg.type, env), "not_sent", message.attempts, {
          failureCode: tenant ? "tenant_inactive" : "tenant_unavailable",
        });
        message.ack();
        return;
      }
      if (msg.subscriptionScope === "product_user_subscription" && msg.type === "email" && !(await isCurrentProductDunningEmail(env, msg))) {
        console.info(`[notifications/queue] skipped stale Product subscription notice ${notificationId}`);
        message.ack();
        return;
      }
      if (msg.subscriptionScope === "product_user_subscription" && msg.type === "in_app" && !(await isCurrentProductDunningInbox(env, msg))) {
        console.info(`[notifications/queue] skipped stale Product inbox notice ${notificationId}`);
        message.ack();
        return;
      }
      if (msg.subscriptionScope === "platform_subscription" && !(await isCurrentPlatformDunningEmail(env, msg))) {
        console.info(`[notifications/queue] skipped stale platform subscription notice ${notificationId}`);
        message.ack();
        return;
      }
      if (msg.type !== "in_app" && msg.spaceId && await isSpaceNetworkEgressDenied(env.PLATFORM_DB, msg.spaceId)) {
        console.warn(`[notifications/queue] blocked ${msg.type} egress for air-gapped space ${msg.spaceId}`);
        await recordNotificationDeliveryAttempt(env, msg, notificationId, notificationProvider(msg.type, env), "not_sent", message.attempts, {
          failureCode: "space_egress_blocked",
        });
        message.ack();
        return;
      }
      if (msg.type === "webhook" && !msg.spaceId) {
        console.warn("[notifications/queue] scoped webhook missing spaceId; denying egress");
        await recordNotificationDeliveryAttempt(env, msg, notificationId, notificationProvider(msg.type, env), "not_sent", message.attempts, {
          failureCode: "webhook_space_required",
        });
        message.ack();
        return;
      }
      if (msg.type === "web_push" && !msg.spaceId) {
        console.warn("[notifications/queue] browser push missing spaceId; denying egress");
        await recordNotificationDeliveryAttempt(env, msg, notificationId, notificationProvider(msg.type, env), "not_sent", message.attempts, {
          failureCode: "web_push_space_required",
        });
        message.ack();
        return;
      }
      switch (msg.type) {
        case "email": {
          if (!msg.email) {
            console.warn("[notifications/queue] email message missing email address, acking");
            await recordNotificationDeliveryAttempt(env, msg, notificationId, emailProviderLabel(env), "not_sent", message.attempts, {
              failureCode: "email_recipient_missing",
            });
            message.ack();
            break;
          }

          let result: Awaited<ReturnType<typeof sendEmailNow>>;
          try {
            result = await sendEmailNow(env, msg, notificationId);
          } catch {
            await recordNotificationDeliveryAttempt(env, msg, notificationId, emailProviderLabel(env), "attempt_ambiguous", message.attempts, {
              failureCode: "provider_request_ambiguous",
            });
            message.retry();
            break;
          }
          if (!result.ok) {
            console.error(
              `[notifications/queue] Email provider error ${result.status ?? "unknown"} notification=${notificationId}`
            );
            await recordNotificationDeliveryAttempt(env, msg, notificationId, emailProviderLabel(env), "provider_rejected", message.attempts, {
              ...(result.status === undefined ? {} : { httpStatus: result.status }),
              failureCode: "provider_rejected",
            });
            message.retry();
            break;
          }

          await recordNotificationDeliveryAttempt(env, msg, notificationId, emailProviderLabel(env), "provider_accepted", message.attempts, {
            ...(result.status === undefined ? {} : { httpStatus: result.status }),
            ...(result.providerReceiptId ? { providerReceiptId: result.providerReceiptId } : {}),
          });
          message.ack();
          break;
        }

        case "in_app": {
          if (msg.subscriptionScope === "product_user_subscription") {
            try {
              const result = await persistProductUserInboxNotification(env, msg, notificationId);
              await recordNotificationDeliveryAttempt(env, msg, notificationId, "internal", result === "persisted" ? "persisted" : "not_sent", message.attempts,
                result === "stale" ? { failureCode: "subscription_recovered_before_inbox_persist" } : undefined);
              message.ack();
            } catch {
              await recordNotificationDeliveryAttempt(env, msg, notificationId, "internal", "attempt_ambiguous", message.attempts, {
                failureCode: "product_user_inbox_persist_ambiguous",
              });
              message.retry();
            }
            break;
          }
          if (!msg.userId) {
            console.warn("[notifications/queue] in_app message missing userId, acking");
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "internal", "not_sent", message.attempts, {
              failureCode: "in_app_user_missing",
            });
            message.ack();
            break;
          }
          const language = await recipientLanguage(env.PLATFORM_DB, { userId: msg.userId });
          await env.PLATFORM_DB.prepare(
            `INSERT OR IGNORE INTO notifications (id, tenant_id, user_id, type, title, body, created_at)
             VALUES (?, ?, ?, 'in_app', ?, ?, datetime('now'))`
          )
            .bind(
              notificationId ?? `in-app:${message.id}`,
              msg.tenantId,
              msg.userId,
              localizeServerText(msg.subject ?? msg.title ?? "(no subject)", language),
              msg.data ? JSON.stringify(msg.data) : localizeServerText(msg.body ?? "", language)
            )
            .run();

          await recordNotificationDeliveryAttempt(env, msg, notificationId, "internal", "persisted", message.attempts);
          message.ack();
          break;
        }

        case "webhook": {
          if (!msg.webhookUrl) {
            console.warn("[notifications/queue] webhook message missing webhookUrl, acking");
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "webhook", "not_sent", message.attempts, {
              failureCode: "webhook_url_missing",
            });
            message.ack();
            break;
          }

          // G-AS03: SSRF guard — reject webhooks targeting internal/private ranges
          const ssrfCheck = await checkSsrf(msg.webhookUrl);
          if (ssrfCheck.blocked) {
            console.warn(`[notifications/queue] webhook blocked by SSRF guard: ${ssrfCheck.reason}`);
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "webhook", "not_sent", message.attempts, {
              failureCode: "webhook_target_blocked",
            });
            message.ack();
            break;
          }

          const body = JSON.stringify(msg.data ?? {});
          const eventId = notificationId ?? `webhook:${message.id}`;
          const sentAt = new Date().toISOString();
          const signature = await hmacSha256Hex(body, env.WEBHOOK_SIGNING_SECRET);
          const signedEnvelope = await hmacSha256Hex(`${sentAt}.${eventId}.${body}`, env.WEBHOOK_SIGNING_SECRET);

          let res: Response;
          try {
            res = await fetch(msg.webhookUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Naelao-Signature": signature,
                "X-Naelao-Signature-Version": "2",
                "X-Naelao-Signature-V2": `v1=${signedEnvelope}`,
                "X-Naelao-Event-Id": eventId,
                "X-Naelao-Sent-At": sentAt,
                "Idempotency-Key": eventId,
              },
              body,
              redirect: "manual",
              signal: AbortSignal.timeout(10_000),
            });
          } catch {
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "webhook", "attempt_ambiguous", message.attempts, {
              failureCode: "provider_request_ambiguous",
            });
            message.retry();
            break;
          }

          if (!res.ok) {
            console.error(`[notifications/queue] webhook delivery failed status=${res.status}`);
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "webhook", "provider_rejected", message.attempts, {
              httpStatus: res.status,
              failureCode: "provider_rejected",
            });
            message.retry();
            break;
          }

          await recordNotificationDeliveryAttempt(env, msg, notificationId, "webhook", "provider_accepted", message.attempts, {
            httpStatus: res.status,
          });
          message.ack();
          break;
        }

        case "push": {
          // G-P11/G-P12: APNs push notification with correct DER→P1363 signature
          if (!env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_PRIVATE_KEY_BASE64 || !env.APNS_BUNDLE_ID) {
            console.warn("[notifications/queue] APNs not configured, skipping push notification");
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "apns", "not_sent", message.attempts, {
              failureCode: "provider_not_configured",
            });
            message.ack();
            break;
          }

          const deviceToken = msg.deviceToken;
          if (!deviceToken) {
            console.warn("[notifications/queue] push message missing deviceToken, acking");
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "apns", "not_sent", message.attempts, {
              failureCode: "device_token_missing",
            });
            message.ack();
            break;
          }

          try {
            const language = await recipientLanguage(env.PLATFORM_DB, { userId: msg.userId });
            await sendApnsPush(
              env,
              deviceToken,
              localizeServerText(msg.title ?? "Notification", language),
              localizeServerText(msg.body ?? "", language)
            );
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "apns", "provider_accepted", message.attempts);
            message.ack();
          } catch (pushErr) {
            console.error(`[notifications/queue] APNs push failed (${safeErrorName(pushErr)})`);
            const status = pushErr instanceof Error ? Number(pushErr.message.match(/^APNs push failed: (\d{3})/)?.[1]) : NaN;
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "apns", Number.isFinite(status) ? "provider_rejected" : "attempt_ambiguous", message.attempts, {
              ...(Number.isFinite(status) ? { httpStatus: status } : {}),
              failureCode: Number.isFinite(status) ? "provider_rejected" : "provider_request_ambiguous",
            });
            message.retry();
          }
          break;
        }

        case "web_push": {
          const pushGate = msg.userId
            ? await checkPushPreferences(env.PLATFORM_DB, { spaceId: msg.spaceId!, userId: msg.userId, alertKind: msg.alertKind, notificationId })
            : { deliver: true as const };
          if (!pushGate.deliver) {
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "web_push", "not_sent", message.attempts, { failureCode: pushGate.reason });
            message.ack();
            break;
          }
          try {
            const delivered = await sendBrowserPush(env, { ...msg, notificationId });
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "web_push", delivered > 0 ? "provider_accepted" : "not_sent", message.attempts, {
              ...(delivered > 0 ? {} : { failureCode: "no_active_subscriptions" }),
            });
            message.ack();
          } catch (pushErr) {
            console.error(`[notifications/queue] browser push failed (${safeErrorName(pushErr)})`);
            await recordNotificationDeliveryAttempt(env, msg, notificationId, "web_push", "attempt_ambiguous", message.attempts, {
              failureCode: "provider_request_ambiguous",
            });
            message.retry();
          }
          break;
        }

        default: {
          // Exhaust the union — TypeScript will warn if a case is unhandled
          const _exhaustive: never = msg.type;
          // The configured consumer retries this poison message and then routes it to the
          // notification DLQ, whose handler records terminal non-PII status without resending.
          console.warn("[notifications/queue] unknown message type — retrying to configured DLQ", _exhaustive);
          message.retry();
          break;
        }
      }
    } catch (err) {
      console.error(`[notifications/queue] error processing message (${safeErrorName(err)})`);
      message.retry();
    }
  });
}

// ── Hono app ──────────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: NotificationsEnv }>();
const MAX_NOTIFY_REQUEST_BYTES = 256 * 1024;
/** A picture of up to 5 MB as base64; only a request that carries one may be this large. */
const MAX_NOTIFY_PHOTO_BYTES = 7 * 1024 * 1024;
const MAX_PUSH_REQUEST_BYTES = 16 * 1024;

app.use("*", requestId);
app.use("*", async (c, next) => {
  validateEnv(c.env);
  await next();
});

// POST /internal/notify — synchronous notification dispatch. Reachable only via service binding
// (workers_dev=false, same trust model as every other internal-only worker on this platform —
// see wrangler.toml). Every caller (NaelaoAgentDO's approval-request email, the `notifications`
// and `business-email` prebuilt scripts) already posts here; this route never existed, so those
// calls have always 404'd and been silently swallowed by the caller's own best-effort try/catch.
// Email, web_push, and paired chat channels have synchronous paths; APNs/FCM remain queue-only
// here and report `delivered: false` rather than pretending to work.
type SynchronousNotificationDescriptor = {
  channel: string;
  provider: NotificationDeliveryProvider;
};

function synchronousNotificationDescriptor(value: unknown, env: NotificationsEnv): SynchronousNotificationDescriptor {
  const requested = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (requested === "email") return { channel: "email", provider: emailProviderLabel(env) };
  if (requested === "web_push") return { channel: "web_push", provider: "web_push" };
  if (requested === "apns" || requested === "fcm") return { channel: "push", provider: requested };
  if (["slack", "discord", "whatsapp", "telegram"].includes(requested)) {
    return { channel: requested, provider: requested as NotificationDeliveryProvider };
  }
  if (requested === "webhook") return { channel: "webhook", provider: "webhook" };
  if (requested === "in_app") return { channel: "in_app", provider: "internal" };
  return { channel: "other", provider: "other" };
}

function synchronousNotificationId(value: unknown): string | null {
  if (value === undefined) return `sync-${crypto.randomUUID()}`;
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value) ? value : null;
}

type ExistingNotificationOutcome = {
  outcome: NotificationDeliveryOutcome;
  last_http_status: number | null;
  provider_receipt_id: string | null;
  failure_code: string | null;
};

async function claimSynchronousNotification(
  env: NotificationsEnv,
  tenantId: string,
  notificationId: string,
  descriptor: SynchronousNotificationDescriptor,
): Promise<{ claimed: boolean; existing: ExistingNotificationOutcome | null }> {
  const now = new Date().toISOString();
  const insert = await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO notification_delivery_attempts (
      tenant_id,notification_id,channel,provider,outcome,attempt_count,queue_attempts,
      last_http_status,provider_receipt_id,failure_code,first_attempt_at,last_attempt_at,accepted_at,updated_at
    ) VALUES (?,?,?,?,'attempt_ambiguous',1,1,NULL,NULL,'dispatch_in_progress',?,?,NULL,?)`)
    .bind(tenantId, notificationId, descriptor.channel, descriptor.provider, now, now, now).run();
  if (insert.meta.changes === 1) return { claimed: true, existing: null };
  const readExisting = () => env.PLATFORM_DB.prepare(`SELECT outcome,last_http_status,provider_receipt_id,failure_code
      FROM notification_delivery_attempts WHERE tenant_id=? AND notification_id=? AND channel=? AND provider=?`)
    .bind(tenantId, notificationId, descriptor.channel, descriptor.provider).first<ExistingNotificationOutcome>();
  const existing = await readExisting();
  if (existing?.outcome === "not_sent") {
    // D18.M3.1 (fixes D-021): a not_sent attempt made no provider call, so the same operation ID may dispatch
    // again. The conditional UPDATE lets exactly one concurrent retry win the reclaim.
    const reclaim = await env.PLATFORM_DB.prepare(`UPDATE notification_delivery_attempts
        SET outcome='attempt_ambiguous',failure_code='dispatch_in_progress',last_http_status=NULL,provider_receipt_id=NULL,
            attempt_count=attempt_count+1,last_attempt_at=?,accepted_at=NULL,updated_at=?
        WHERE tenant_id=? AND notification_id=? AND channel=? AND provider=? AND outcome='not_sent'`)
      .bind(now, now, tenantId, notificationId, descriptor.channel, descriptor.provider).run();
    if (reclaim.meta.changes === 1) return { claimed: true, existing: null };
    return { claimed: false, existing: (await readExisting()) ?? null };
  }
  return { claimed: false, existing: existing ?? null };
}

async function finishSynchronousNotification(
  env: NotificationsEnv,
  tenantId: string,
  notificationId: string,
  descriptor: SynchronousNotificationDescriptor,
  outcome: NotificationDeliveryOutcome,
  details: { httpStatus?: number; providerReceiptId?: string; failureCode?: string } = {},
): Promise<boolean> {
  const now = new Date().toISOString();
  const receipt = details.providerReceiptId && /^[A-Za-z0-9._:=+\/-]{1,128}$/.test(details.providerReceiptId)
    ? details.providerReceiptId : null;
  const failureCode = details.failureCode && /^[a-z0-9_-]{1,80}$/i.test(details.failureCode)
    ? details.failureCode : null;
  try {
    const result = await env.PLATFORM_DB.prepare(`UPDATE notification_delivery_attempts
        SET outcome=?,last_http_status=?,provider_receipt_id=COALESCE(?,provider_receipt_id),
            failure_code=?,last_attempt_at=?,accepted_at=?,updated_at=?
        WHERE tenant_id=? AND notification_id=? AND channel=? AND provider=?
          AND outcome='attempt_ambiguous' AND failure_code='dispatch_in_progress'`)
      .bind(outcome, details.httpStatus ?? null, receipt, failureCode, now,
        outcome === "provider_accepted" || outcome === "persisted" ? now : null, now,
        tenantId, notificationId, descriptor.channel, descriptor.provider).run();
    return result.meta.changes === 1;
  } catch (error) {
    console.warn("[notifications/sync] delivery outcome persistence unavailable", safeErrorName(error));
    return false;
  }
}

function storedSynchronousOutcomeResponse(
  c: Context<{ Bindings: NotificationsEnv }>,
  channel: string,
  notificationId: string,
  outcome: ExistingNotificationOutcome,
) {
  const accepted = outcome.outcome === "provider_accepted" || outcome.outcome === "persisted";
  return c.json({
    delivered: accepted,
    accepted,
    outcome: outcome.outcome,
    channel,
    notification_id: notificationId,
    ...(outcome.provider_receipt_id ? { provider_receipt_id: outcome.provider_receipt_id } : {}),
    ...(outcome.failure_code ? { failure_code: outcome.failure_code } : {}),
    outcome_recorded: true,
    idempotent_replay: true,
    ...(outcome.outcome === "attempt_ambiguous" ? { reconcile_required: true } : {}),
  }, accepted ? 200 : outcome.outcome === "provider_rejected" ? 502 : 409);
}

// POST /internal/notify — synchronous notification dispatch. Reachable only via service binding.
// Claim the stable operation ID before provider egress. Accepted and ambiguous IDs are never sent
// again automatically; a new intentional operation needs a new ID. Provider acceptance is not
// inbox delivery. The outcome ledger stores no recipient, endpoint, message, or device token.
// D20.M2.3: fan one product event out to the Space's subscriptions.
app.use("/internal/events", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.post("/internal/events", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) throw badRequest("x-naelao-tenant-id header is required");
  const body = await c.req.json<{ type?: unknown; space_id?: unknown; project_id?: unknown; agent_id?: unknown; session_id?: unknown; run_id?: unknown }>();
  if (!isEventType(body.type) || typeof body.space_id !== "string" || !body.space_id) throw badRequest("type and space_id are required");
  if (!c.env.NOTIFICATIONS_QUEUE) return c.json({ queued: 0 }, 503);
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const queued = await publishEvent(c.env.PLATFORM_DB, c.env.NOTIFICATIONS_QUEUE as unknown as WebhookQueue, {
    tenantId, spaceId: body.space_id, type: body.type, projectId: text(body.project_id), agentId: text(body.agent_id),
    sessionId: text(body.session_id), runId: text(body.run_id),
  });
  return c.json({ queued }, 202);
});

app.post("/internal/notify", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) throw badRequest("x-naelao-tenant-id header is required");
  const tenant = await c.env.PLATFORM_DB.prepare("SELECT status FROM orgs WHERE id = ?").bind(tenantId).first<{ status: string }>();
  if (tenant?.status !== "active") {
    return c.json({ delivered: false, reason: tenant ? "tenant_suspended" : "tenant_not_found" }, 403);
  }
  let body: {
    channel?: string;
    space_id?: string;
    to?: string;
    subject?: string;
    body?: string;
    html?: string;
    reply_to?: string;
    message?: string;
    actions?: Array<{ id: string; label: string }>;
    user_id?: string;
    notification_id?: string;
    installation_id?: string;
    provider_connection_id?: string;
    thread_ts?: string;
    message_thread_id?: string;
    reply_to_message_id?: string;
    /** A subscription email that carries a one-click unsubscribe: for this member when user_id is given, else for the Space. */
    unsubscribe?: "daily_digest";
    /** Optional web_push alert kind (decision, failure, sign_in, credits, routine). */
    alert_kind?: string;
    /** Optional catalogue kind (D18.M1.1). Unknown kinds are refused before any claim or egress. */
    kind?: string;
    photo?: { base64?: unknown; filename?: unknown };
    voice?: { base64?: unknown; filename?: unknown };
  };
  try {
    const raw = await readBoundedRequestText(c.req.raw, MAX_NOTIFY_PHOTO_BYTES);
    const parsed: unknown = JSON.parse(raw);
    if (raw.length > MAX_NOTIFY_REQUEST_BYTES && !(parsed as { photo?: unknown } | null)?.photo && !(parsed as { voice?: unknown } | null)?.voice) throw new RequestBodyTooLargeError();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_request_body");
    body = parsed as typeof body;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
    return c.json({ error_code: "invalid_request_body" }, 400);
  }
  if (body.kind !== undefined && !isNotificationKind(body.kind)) return c.json({ error_code: "unknown_notification_kind" }, 400);
  const notificationId = synchronousNotificationId(body.notification_id);
  if (!notificationId) return c.json({ error_code: "invalid_notification_id" }, 400);
  const descriptor = synchronousNotificationDescriptor(body.channel, c.env);
  let claim: { claimed: boolean; existing: ExistingNotificationOutcome | null };
  try {
    claim = await claimSynchronousNotification(c.env, tenantId, notificationId, descriptor);
  } catch {
    return c.json({ delivered: false, outcome: "not_sent", channel: descriptor.channel,
      notification_id: notificationId, reason: "notification_outcome_unavailable" }, 503);
  }
  if (!claim.claimed) {
    if (claim.existing) return storedSynchronousOutcomeResponse(c, descriptor.channel, notificationId, claim.existing);
    return c.json({ delivered: false, outcome: "attempt_ambiguous", channel: descriptor.channel,
      notification_id: notificationId, reconcile_required: true, reason: "notification_outcome_unavailable" }, 503);
  }

  const record = async (
    outcome: NotificationDeliveryOutcome,
    details: { httpStatus?: number; providerReceiptId?: string; failureCode?: string } = {},
  ) => finishSynchronousNotification(c.env, tenantId, notificationId, descriptor, outcome, details);
  const notSent = async (failureCode: string, status: 400 | 403 | 404 | 503 = 403) => {
    const outcomeRecorded = await record("not_sent", { failureCode });
    return c.json({ delivered: false, outcome: "not_sent", channel: descriptor.channel,
      notification_id: notificationId, reason: failureCode, outcome_recorded: outcomeRecorded }, status);
  };

  if (body.space_id) {
    let activeSpace: { id: string } | null;
    try {
      activeSpace = await c.env.PLATFORM_DB.prepare(
        `SELECT s.id FROM spaces s WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'
         AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = s.tenant_id AND o.status = 'active')`,
      ).bind(body.space_id, tenantId).first<{ id: string }>();
    } catch {
      return notSent("scope_check_unavailable", 503);
    }
    if (!activeSpace) return notSent("space_inactive");
  }

  // D18.8.2 / D18.8.3: a catalogue kind honours the user's and Space's channel choices, mutes and quiet
  // hours before any egress. A deferral returns the instant the quiet window ends; the caller re-queues.
  if (body.kind !== undefined && typeof body.user_id === "string" && body.user_id) {
    const gate = await checkDispatchGate(c.env.PLATFORM_DB, {
      tenantId, userId: body.user_id, spaceId: body.space_id ?? null,
      kind: body.kind as NotificationKind, channel: descriptor.channel, now: new Date(),
    });
    if (!gate.allow) {
      if (gate.reason === "quiet_hours") {
        const outcomeRecorded = await record("not_sent", { failureCode: "quiet_hours" });
        // D18.8.3: held, then sent once when the window ends, under the same id (not_sent may be re-dispatched).
        const deferred = await deferNotification(c.env, tenantId, { ...body, notification_id: notificationId }, gate.deliverAfter);
        return c.json({ delivered: false, outcome: "not_sent", channel: descriptor.channel,
          notification_id: notificationId, reason: "quiet_hours", deliver_after: gate.deliverAfter, deferred,
          outcome_recorded: outcomeRecorded }, 409);
      }
      return notSent(gate.reason);
    }
  }

  if (descriptor.channel === "email") {
    if (typeof body.to !== "string" || !body.to.trim()) return notSent("email_recipient_missing", 400);
    if (body.space_id && await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, body.space_id)) {
      return notSent("space_egress_blocked");
    }
    let result: Awaited<ReturnType<typeof sendEmailNow>>;
    // D18.M2.4: scoped to this Space's digest, so the link can stop nothing else.
    let unsubscribeUrl: string | undefined;
    if (body.unsubscribe === "daily_digest" && body.space_id && c.env.PUBLIC_API_URL && c.env.PLATFORM_SECRET) {
      const token = await signUnsubscribeToken(c.env.PLATFORM_SECRET, { tenantId, userId: body.user_id ? `member:${body.space_id}:${body.user_id}` : `space:${body.space_id}`, kind: "daily_digest" });
      unsubscribeUrl = `${c.env.PUBLIC_API_URL}/v1/unsubscribe?token=${token}`;
    }
    const stopLine = unsubscribeUrl ? localizeServerText(`Stop these emails: ${unsubscribeUrl}`, await recipientLanguage(c.env.PLATFORM_DB, { userId: body.user_id, email: body.to })) : "";
    try {
      result = await sendEmailNow(c.env, {
        tenantId,
        email: body.to,
        subject: body.subject ?? "(no subject)",
        html: `${body.html ?? safeEmailBody(String(body.body ?? ""))}${stopLine ? `\n\n${stopLine}` : ""}`,
        ...(unsubscribeUrl ? { headers: unsubscribeHeaders(unsubscribeUrl) } : {}),
        ...(body.reply_to ? { replyTo: body.reply_to } : {}),
      }, notificationId);
    } catch {
      const outcomeRecorded = await record("attempt_ambiguous", { failureCode: "provider_request_ambiguous" });
      return c.json({ delivered: false, outcome: "attempt_ambiguous", channel: "email",
        notification_id: notificationId, reconcile_required: true, outcome_recorded: outcomeRecorded }, 502);
    }
    if (!result.ok) {
      const outcome: NotificationDeliveryOutcome = (result.status ?? 0) >= 500
        ? "attempt_ambiguous" : "provider_rejected";
      const outcomeRecorded = await record(outcome, {
        ...(result.status === undefined ? {} : { httpStatus: result.status }),
        failureCode: outcome === "attempt_ambiguous" ? "provider_request_ambiguous" : "provider_rejected",
      });
      return c.json({ delivered: false, outcome, channel: "email",
        notification_id: notificationId, status: result.status ?? null, outcome_recorded: outcomeRecorded,
        ...(outcome === "attempt_ambiguous" ? { reconcile_required: true } : {}) }, 502);
    }
    const outcomeRecorded = await record("provider_accepted", {
      ...(result.status === undefined ? {} : { httpStatus: result.status }),
      ...(result.providerReceiptId ? { providerReceiptId: result.providerReceiptId } : {}),
    });
    return c.json({ delivered: true, accepted: true, outcome: "provider_accepted", channel: "email",
      notification_id: notificationId, from: result.from,
      ...(result.providerReceiptId ? { provider_receipt_id: result.providerReceiptId } : {}),
      outcome_recorded: outcomeRecorded });
  }

  if (descriptor.channel === "web_push") {
    if (typeof body.user_id !== "string" || !body.user_id || !body.space_id) return notSent("web_push_scope_required", 400);
    if (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, body.space_id)) {
      return notSent("space_egress_blocked");
    }
    // The user's Activity-page switches and quiet hours; the in-app item is unaffected.
    const pushGate = await checkPushPreferences(c.env.PLATFORM_DB, {
      spaceId: body.space_id, userId: body.user_id, alertKind: body.alert_kind, notificationId,
    });
    if (!pushGate.deliver) return notSent(pushGate.reason);
    let delivered: number;
    try {
      delivered = await sendBrowserPush(c.env, {
        type: "web_push", tenantId, userId: body.user_id, notificationId,
        ...(body.alert_kind ? { alertKind: body.alert_kind } : {}),
        ...(body.space_id ? { spaceId: body.space_id } : {}),
        ...(body.subject ? { title: body.subject } : {}),
        ...((body.message ?? body.body) ? { body: body.message ?? body.body } : {}),
      });
    } catch (error) {
      const failureCode = error instanceof Error && /not configured/i.test(error.message)
        ? "provider_not_configured" : "provider_request_ambiguous";
      const outcome = failureCode === "provider_not_configured" ? "not_sent" : "attempt_ambiguous";
      const outcomeRecorded = await record(outcome, { failureCode });
      return c.json({ delivered: false, outcome, channel: "web_push", notification_id: notificationId,
        ...(outcome === "attempt_ambiguous" ? { reconcile_required: true } : {}), outcome_recorded: outcomeRecorded }, 502);
    }
    if (delivered === 0) return notSent("no_active_subscription", 404);
    const outcomeRecorded = await record("provider_accepted");
    return c.json({ delivered: true, accepted: true, outcome: "provider_accepted", channel: "web_push",
      notification_id: notificationId, devices: delivered, outcome_recorded: outcomeRecorded });
  }

  if (["slack", "discord", "whatsapp", "telegram"].includes(descriptor.channel)) {
    const chatChannel = descriptor.channel;
    if (body.to !== undefined && typeof body.to !== "string") return notSent("recipient_invalid", 400);
    if (body.actions !== undefined && (!Array.isArray(body.actions) || body.actions.some((action) =>
      !action || typeof action !== "object" || typeof action.id !== "string" || typeof action.label !== "string"))) {
      return notSent("actions_invalid", 400);
    }
    let result: Awaited<ReturnType<typeof sendChatMessage>>;
    try {
      result = await sendChatMessage(c.env, {
        channel: chatChannel,
        tenantId,
        spaceId: body.space_id ?? "",
        to: String(body.to ?? ""),
        message: String(body.message ?? body.body ?? ""),
        ...(body.actions ? { actions: body.actions } : {}),
        ...(typeof body.photo?.base64 === "string" && typeof body.photo.filename === "string" ? { photo: { base64: body.photo.base64, filename: body.photo.filename } } : {}),
        ...(typeof body.voice?.base64 === "string" && typeof body.voice.filename === "string" ? { voice: { base64: body.voice.base64, filename: body.voice.filename } } : {}),
        ...(typeof body.installation_id === "string" ? { installationId: body.installation_id } : {}),
        ...(typeof body.provider_connection_id === "string" ? { providerConnectionId: body.provider_connection_id } : {}),
        ...(typeof body.thread_ts === "string" && /^\d{1,20}\.\d{1,10}$/.test(body.thread_ts) ? { threadTs: body.thread_ts } : {}),
        ...(typeof body.message_thread_id === "string" && /^\d{1,20}$/.test(body.message_thread_id) ? { messageThreadId: Number(body.message_thread_id) } : {}),
        ...(typeof body.reply_to_message_id === "string" && /^\d{1,20}$/.test(body.reply_to_message_id) ? { replyToMessageId: Number(body.reply_to_message_id) } : {}),
      });
    } catch {
      const outcomeRecorded = await record("attempt_ambiguous", { failureCode: "provider_request_ambiguous" });
      return c.json({ delivered: false, outcome: "attempt_ambiguous", channel: chatChannel,
        notification_id: notificationId, reconcile_required: true, outcome_recorded: outcomeRecorded }, 502);
    }
    if (!result.delivered) {
      const knownPreflightFailure = !result.status && !/rejected/i.test(result.reason ?? "")
        && !/send failed/i.test(result.reason ?? "");
      const outcome: NotificationDeliveryOutcome = knownPreflightFailure
        ? "not_sent" : (result.status ?? 0) >= 500 || /send failed/i.test(result.reason ?? "")
          ? "attempt_ambiguous" : result.status !== undefined || /rejected/i.test(result.reason ?? "")
          ? "provider_rejected" : "attempt_ambiguous";
      const failureCode = outcome === "not_sent" ? "channel_not_ready"
        : outcome === "provider_rejected" ? "provider_rejected" : "provider_request_ambiguous";
      const outcomeRecorded = await record(outcome, {
        ...(result.status === undefined ? {} : { httpStatus: result.status }), failureCode,
      });
      return c.json({ delivered: false, outcome, channel: chatChannel, notification_id: notificationId,
        ...(result.reason ? { reason: result.reason } : {}),
        ...(outcome === "attempt_ambiguous" ? { reconcile_required: true } : {}), outcome_recorded: outcomeRecorded },
        outcome === "not_sent" ? 403 : outcome === "provider_rejected" ? 502 : 409);
    }
    const outcomeRecorded = await record("provider_accepted", {
      ...(result.providerReceiptId ? { providerReceiptId: result.providerReceiptId } : {}),
    });
    return c.json({ delivered: true, accepted: true, outcome: "provider_accepted", channel: chatChannel,
      notification_id: notificationId,
      ...(result.providerReceiptId ? { provider_receipt_id: result.providerReceiptId } : {}),
      outcome_recorded: outcomeRecorded });
  }

  const outcomeRecorded = await record("not_sent", { failureCode: "channel_not_wired" });
  return c.json({ delivered: false, outcome: "not_sent", channel: descriptor.channel,
    notification_id: notificationId, reason: "channel_not_wired", outcome_recorded: outcomeRecorded }, 501);
});

// Browser subscriptions are reached through a Space membership-gated route which mints an
// internal tenant HMAC before calling this worker. Subscription secrets are encrypted at rest.
app.use("/internal/reconcile/*", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
// Operator reconciler (NQA06): dry-run by default; only `dry_run:false` mutates. Tenant = header tenant.
app.post("/internal/reconcile/delivery-attempts", async (c) => {
  const body = await c.req.json().catch(() => ({})) as { dry_run?: unknown; older_than_minutes?: unknown; limit?: unknown };
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const report = await reconcileDeliveryAttempts(c.env.PLATFORM_DB, {
    dryRun: body.dry_run !== false, tenantId: c.req.header("x-naelao-tenant-id") ?? "",
    olderThanMinutes: num(body.older_than_minutes), limit: num(body.limit),
  });
  return c.json({ report }, 200, { "cache-control": "no-store" });
});
// D18.M2.1 per-user and Space-default channel preferences. Owner ids: a user id, or `space:<space_id>` for a
// Space default. Only the router (through the internal token) reaches these routes.
app.use("/internal/preferences/*", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
function preferenceOwnerId(scope: string | undefined, id: string | undefined): string | null {
  if (!id || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return null;
  if (scope === "user") return id;
  if (scope === "space") return `space:${id}`;
  return null;
}
app.get("/internal/preferences/:scope/:id", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const ownerId = preferenceOwnerId(c.req.param("scope"), c.req.param("id"));
  if (!tenantId || !ownerId) return c.json({ error_code: "invalid_preference_scope" }, 400);
  const rows = await c.env.PLATFORM_DB.prepare(`SELECT kind, channels_json, muted_until, updated_at FROM notification_kind_preferences
      WHERE tenant_id = ? AND owner_id = ? ORDER BY kind`).bind(tenantId, ownerId).all<{ kind: string; channels_json: string; muted_until: string | null; updated_at: string }>();
  return c.json({ preferences: (rows.results ?? []).map((row) => ({ kind: row.kind, channels: JSON.parse(row.channels_json) as unknown,
    muted_until: row.muted_until, updated_at: row.updated_at })) });
});
app.put("/internal/preferences/:scope/:id/:kind", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const ownerId = preferenceOwnerId(c.req.param("scope"), c.req.param("id"));
  const kind = c.req.param("kind");
  if (!tenantId || !ownerId) return c.json({ error_code: "invalid_preference_scope" }, 400);
  if (!isNotificationKind(kind)) return c.json({ error_code: "unknown_notification_kind" }, 400);
  let body: { channels?: unknown; muted_until?: unknown };
  try {
    const parsed: unknown = JSON.parse(await readBoundedRequestText(c.req.raw, 4096));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_body");
    body = parsed as typeof body;
  } catch {
    return c.json({ error_code: "invalid_request_body" }, 400);
  }
  const channels = parseChannels(body.channels);
  if (!channels) return c.json({ error_code: "invalid_channels" }, 400);
  if (body.muted_until !== undefined && body.muted_until !== null && (typeof body.muted_until !== "string" || !Number.isFinite(Date.parse(body.muted_until)))) {
    return c.json({ error_code: "invalid_muted_until" }, 400);
  }
  const mutedUntil = typeof body.muted_until === "string" ? new Date(Date.parse(body.muted_until)).toISOString() : null;
  const now = new Date().toISOString();
  await c.env.PLATFORM_DB.prepare(`INSERT INTO notification_kind_preferences (tenant_id, owner_id, kind, channels_json, muted_until, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, owner_id, kind) DO UPDATE SET channels_json = excluded.channels_json,
        muted_until = excluded.muted_until, updated_at = excluded.updated_at`)
    .bind(tenantId, ownerId, kind, JSON.stringify(channels), mutedUntil, now).run();
  return c.json({ kind, channels, muted_until: mutedUntil, updated_at: now });
});

app.use("/internal/push/*", requireInternalHmac((c) => c.env.PLATFORM_SECRET ?? ""));
app.get("/internal/push/config", (c) => {
  if (!c.env.WEB_PUSH_VAPID_PUBLIC_KEY) return c.json({ enabled: false, configured: false });
  return c.json({ enabled: true, publicKey: c.env.WEB_PUSH_VAPID_PUBLIC_KEY });
});
app.put("/internal/push/subscription", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!tenantId || !userId || !c.env.PLATFORM_SECRET) throw badRequest("authenticated tenant/user and platform encryption key required");
  let input: { subscription?: unknown };
  try {
    input = JSON.parse(await readBoundedRequestText(c.req.raw, MAX_PUSH_REQUEST_BYTES)) as { subscription?: unknown };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
    return c.json({ error_code: "invalid_request_body" }, 400);
  }
  const subscription = validatePushSubscription(input.subscription);
  if (!subscription) throw badRequest("invalid or unsupported browser push subscription");
  const endpointHash = await hashEndpoint(subscription.endpoint);
  const encrypted = await encryptSubscription(subscription, c.env.PLATFORM_SECRET);
  const saved = await c.env.PLATFORM_DB.prepare(
    `INSERT INTO web_push_subscriptions (endpoint_hash, tenant_id, user_id, encrypted_subscription)
     SELECT ?, ?, ?, ?
     WHERE EXISTS (
       SELECT 1 FROM web_push_subscriptions WHERE tenant_id = ? AND user_id = ? AND endpoint_hash = ?
     ) OR (
       SELECT COUNT(*) FROM web_push_subscriptions WHERE tenant_id = ? AND user_id = ?
     ) < 20
     ON CONFLICT (tenant_id, user_id, endpoint_hash) DO UPDATE SET
       encrypted_subscription = excluded.encrypted_subscription, updated_at = datetime('now')`
  ).bind(endpointHash, tenantId, userId, encrypted, tenantId, userId, endpointHash, tenantId, userId).run();
  if (saved.meta.changes === 0) return c.json({ error_code: "too_many_subscriptions", message: "Remove an old browser before adding another" }, 429);
  return c.json({ saved: true });
});
app.delete("/internal/push/subscription", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!tenantId || !userId) throw badRequest("authenticated tenant and user required");
  let input: { endpoint?: string };
  try {
    input = JSON.parse(await readBoundedRequestText(c.req.raw, MAX_PUSH_REQUEST_BYTES)) as { endpoint?: string };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
    return c.json({ error_code: "invalid_request_body" }, 400);
  }
  if (typeof input.endpoint !== "string") throw badRequest("subscription endpoint required");
  const endpointHash = await hashEndpoint(input.endpoint);
  await c.env.PLATFORM_DB.prepare(
    "DELETE FROM web_push_subscriptions WHERE endpoint_hash = ? AND tenant_id = ? AND user_id = ?"
  ).bind(endpointHash, tenantId, userId).run();
  return c.json({ removed: true });
});

// ── Error handler ─────────────────────────────────────────────────────────────
app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));

// ── Export ────────────────────────────────────────────────────────────────────
// D18.M3.4: apply-mode reconciliation sweep, run by the */15 cron. Logs one summary line per sweep.
export async function runDeliveryReconcileSweep(env: NotificationsEnv): Promise<DeliveryReconcileReport> {
  const report = await reconcileDeliveryAttempts(env.PLATFORM_DB, { dryRun: false, olderThanMinutes: 15 });
  console.log(JSON.stringify({
    event: "notification_delivery_reconcile", dry_run: false, older_than_minutes: report.older_than_minutes,
    scanned: report.scanned, abandoned: report.abandoned.length, ambiguous_total: report.ambiguous_total,
  }));
  return report;
}

export default traceHandlers({
  fetch: app.fetch,
  queue: queue as ExportedHandlerQueueHandler<NotificationsEnv>,
  scheduled: (_controller, env, ctx) => { ctx.waitUntil(runDeliveryReconcileSweep(env)); },
}) satisfies ExportedHandler<NotificationsEnv>;
