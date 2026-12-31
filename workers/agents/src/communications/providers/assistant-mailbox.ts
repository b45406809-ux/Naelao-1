// D12b.8.5: the assistant's own mailbox (assistant_communication_messages + the Email Service binding) behind the
// shared EmailProvider contract. The bot's mail tools reach it through the communication routes. The caller has
// already authorized `scope` for `identity`; `inboxId` is the identity id. Approval, channel, egress, access and
// daily-limit gates stay in sendDraft, and every dispatch is recorded in the send ledger first.
import { EmailProviderError, type EmailProvider, type EmailProviderDraftInput, type EmailProviderMessage, type EmailProviderSendResult } from "../../../../email/src/provider.js";
import type { AgentsEnv } from "../../index.js";
import { channelPreferences, readBody, sendDraft, storeBody, type CommunicationIdentity, type CommunicationScope } from "../core.js";
import { ASSISTANT_MAIL_BACKEND } from "../send-ledger.js";

interface Row {
  id: string; identity_id: string; direction: string; channel: string; sender: string; recipient: string;
  subject: string; thread_id: string | null; status: string; body_key: string; created_at: string;
  provider_message_id: string | null;
}
export interface AssistantMailListed extends EmailProviderMessage {
  /** The row as the mail routes return it. */
  record: Record<string, unknown>;
}
export interface AssistantMailRead extends AssistantMailListed {
  /** The decrypted body. It can hold private verification fields; the route decides who sees them. */
  body: Record<string, unknown>;
}
export interface AssistantMailboxProvider extends EmailProvider {
  listMessages(input: { inboxId: string; limit?: number; cursor?: string | null; query?: string; draftsOnly?: boolean }): Promise<{ items: AssistantMailListed[]; nextCursor: string | null }>;
  getMessage(messageId: string): Promise<AssistantMailRead | null>;
  sendDraft(draftId: string, idempotencyKey: string): Promise<EmailProviderSendResult & { providerMessageId?: string | null }>;
}

const SUPPRESSED = "E_RECIPIENT_SUPPRESSED";
const LIMITED = ["E_RATE_LIMIT_EXCEEDED", "E_DAILY_LIMIT_EXCEEDED"];
/** Keeps the original error code string as the message: the mail tools and routes report it. */
function asProviderError(error: unknown): unknown {
  if (error instanceof EmailProviderError || !(error instanceof Error)) return error;
  const message = error.message;
  const rejected = message.startsWith("email_send_rejected:") ? message.slice("email_send_rejected:".length) : null;
  const code = message === "draft_not_found" ? "not_found"
    : rejected === SUPPRESSED ? "recipient_suppressed"
      : rejected && LIMITED.includes(rejected) ? "rate_limited"
        : message === "send_busy_or_daily_limit" ? "rate_limited"
          : message === "send_reconciliation_required" ? "unavailable"
            : message === "idempotency_key_conflict" || message === "invalid_idempotency_key" ? "invalid_request"
              : "rejected";
  return new EmailProviderError(code, message);
}

const listed = (identity: CommunicationIdentity, record: Record<string, unknown>): AssistantMailListed => {
  const row = record as unknown as Row;
  return {
    id: row.id, inboxId: identity.id, threadId: row.thread_id ?? null, direction: row.direction,
    from: row.sender || null, to: row.recipient ? [row.recipient] : [], cc: [], subject: row.subject,
    receivedAt: row.created_at, record,
  };
};

export function createAssistantMailboxProvider(env: AgentsEnv, scope: CommunicationScope, identity: CommunicationIdentity): AssistantMailboxProvider {
  const owned = (inboxId: string) => {
    if (inboxId !== identity.id) throw new EmailProviderError("not_found", "not_found", 404);
  };
  const find = (id: string) => env.PLATFORM_DB.prepare("SELECT * FROM assistant_communication_messages WHERE id=? AND identity_id=?")
    .bind(id, identity.id).first<Row>();

  /** `id` is fixed by the caller only for keyed sends, so that a retry reuses the same draft. */
  async function draft(inboxId: string, input: EmailProviderDraftInput, id: string): Promise<{ draftId: string }> {
    owned(inboxId);
    if (!(await channelPreferences(env, scope)).enabled.email)
      throw new EmailProviderError("rejected", "assistant_channel_disabled", 403);
    const recipient = String(input.to[0] ?? "").trim().toLowerCase(), subject = input.subject, text = input.text ?? "";
    if (input.to.length !== 1 || input.cc?.length || input.bcc?.length || input.html !== undefined
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || recipient.length > 320
      || subject.length > 998 || /[\r\n\0]/.test(subject) || !text || text.length > 50000)
      throw new EmailProviderError("invalid_request", "invalid_draft", 400);
    const target = input.inReplyTo ? await find(input.inReplyTo) : null;
    if (input.inReplyTo && !target) throw new EmailProviderError("not_found", "reply_target_not_found", 404);
    const inReplyTo = target?.direction === "inbound" ? target.provider_message_id : null;
    const existing = await find(id);
    if (existing) {
      const stored = await readBody(env, identity, id, existing.body_key);
      if (existing.recipient !== recipient || existing.subject !== subject || stored.text !== text || (stored.in_reply_to ?? null) !== inReplyTo)
        throw new EmailProviderError("invalid_request", "idempotency_key_conflict", 409);
      return { draftId: id };
    }
    const key = await storeBody(env, identity, id, { text, untrusted: false, ...(inReplyTo ? { in_reply_to: inReplyTo } : {}) });
    await env.PLATFORM_DB.prepare(
      "INSERT INTO assistant_communication_messages(id,identity_id,direction,sender,recipient,subject,thread_id,status,body_key) VALUES(?,?,'outbound',?,?,?,?,'draft',?)"
    ).bind(id, identity.id, identity.email_address ?? "", recipient, subject, target ? target.thread_id ?? target.id : null, key).run();
    return { draftId: id };
  }

  async function send(draftId: string, idempotencyKey: string) {
    try {
      const sent = await sendDraft(env, scope, identity, draftId, idempotencyKey);
      const row = await find(draftId);
      return {
        messageId: draftId, threadId: row?.thread_id ?? null, status: "sent",
        ...(sent.provider_message_id !== undefined ? { providerMessageId: sent.provider_message_id } : {}),
      };
    } catch (error) {
      throw asProviderError(error);
    }
  }

  return {
    backend: ASSISTANT_MAIL_BACKEND,

    async listMessages({ inboxId, limit = 25, cursor, query = "", draftsOnly }) {
      owned(inboxId);
      const after = cursor ?? "";
      const { results } = await env.PLATFORM_DB.prepare(
        `SELECT id,direction,channel,sender,recipient,subject,status,created_at FROM assistant_communication_messages WHERE identity_id=? AND (?='' OR created_at<(SELECT created_at FROM assistant_communication_messages WHERE id=? AND identity_id=?) OR (created_at=(SELECT created_at FROM assistant_communication_messages WHERE id=? AND identity_id=?) AND id<?)) AND (?='' OR subject LIKE ? OR sender LIKE ?) ${draftsOnly ? "AND direction='outbound' AND status IN ('draft','approved','indeterminate','sending')" : ""} ORDER BY created_at DESC,id DESC LIMIT ?`
      ).bind(identity.id, after, after, identity.id, after, identity.id, after, query, "%" + query + "%", "%" + query + "%", limit + 1)
        .all<Record<string, unknown>>();
      const items = results.slice(0, limit).map(record => listed(identity, record));
      return { items, nextCursor: results.length > limit ? items[items.length - 1]?.id ?? null : null };
    },

    async getMessage(messageId) {
      const row = await find(messageId);
      if (!row) return null;
      const body = await readBody(env, identity, row.id, row.body_key);
      return { ...listed(identity, row as unknown as Record<string, unknown>), text: String(body.text ?? ""), body };
    },

    createDraft(inboxId, input) {
      return draft(inboxId, input, Date.now().toString().padStart(13, "0") + "-" + crypto.randomUUID());
    },

    sendDraft: send,

    async sendMessage(inboxId, input, idempotencyKey) {
      if (!idempotencyKey || idempotencyKey.length > 128)
        throw new EmailProviderError("invalid_request", "invalid_idempotency_key", 400);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([identity.id, idempotencyKey]))));
      const id = "key-" + [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 48);
      await draft(inboxId, input, id);
      return send(id, idempotencyKey);
    },
  };
}
