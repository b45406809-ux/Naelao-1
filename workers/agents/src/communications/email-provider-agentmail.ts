// D12b.8.5: AgentMail behind the one EmailProvider contract (workers/email/src/provider.ts), one adapter per inbox.
// Request and response shapes follow AgentMail's OpenAPI description (docs.agentmail.to/openapi.json, read
// 2026-12-29); not verified against the live API. AgentMail has no send idempotency key and does not know
// Naelao's suppression list, so the host supplies both.
import { readBoundedResponseJson } from "@naelao/http";
import {
  EmailProviderError, type EmailProvider, type EmailProviderDraftInput, type EmailProviderMessage, type EmailProviderSendResult,
} from "../../../email/src/provider.js";

/** Written before a send, so that a retry after an unknown outcome never sends the message a second time. */
export interface EmailSendLedger {
  claim(key: string): Promise<{ state: "new" } | { state: "pending" } | { state: "done"; result: EmailProviderSendResult }>;
  complete(key: string, result: EmailProviderSendResult): Promise<void>;
  /** The provider refused: nothing was sent, so the same key may be tried again. */
  release(key: string): Promise<void>;
}

export interface AgentMailProviderOptions {
  apiKey: string;
  inboxId: string;
  ledger: EmailSendLedger;
  isSuppressed(address: string): Promise<boolean>;
  apiBase?: string;
  /** The host's guarded transport to AgentMail. */
  fetcher: typeof fetch;
}

interface Wire {
  inbox_id?: string; message_id?: string; thread_id?: string; draft_id?: string; labels?: string[]; timestamp?: string;
  from?: string; to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; text?: string;
}

const address = (value: string) => (/<([^>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase();

function message(wire: Wire): EmailProviderMessage {
  return {
    id: String(wire.message_id), inboxId: String(wire.inbox_id), threadId: wire.thread_id ?? null,
    direction: wire.labels?.includes("sent") ? "outbound" : "inbound", from: wire.from ?? null, to: wire.to ?? [], cc: wire.cc ?? [],
    subject: wire.subject ?? "", receivedAt: wire.timestamp ?? null, ...(wire.text !== undefined ? { text: wire.text } : {}),
  };
}

function body(draft: EmailProviderDraftInput): Record<string, unknown> {
  return { to: draft.to, ...(draft.cc ? { cc: draft.cc } : {}), ...(draft.bcc ? { bcc: draft.bcc } : {}), subject: draft.subject,
    ...(draft.text !== undefined ? { text: draft.text } : {}), ...(draft.html !== undefined ? { html: draft.html } : {}) };
}

export function createAgentMailEmailProvider(options: AgentMailProviderOptions): EmailProvider {
  const base = (options.apiBase ?? "https://api.agentmail.to/v0").replace(/\/$/, "");
  const send = options.fetcher;
  const inbox = `${base}/inboxes/${encodeURIComponent(options.inboxId)}`;
  const own = (inboxId: string) => { if (inboxId !== options.inboxId) throw new EmailProviderError("not_found", "unknown inbox", 404); };

  async function call<T>(path: string, payload?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await send(inbox + path, { method: payload === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, accept: "application/json", ...(payload === undefined ? {} : { "content-type": "application/json" }) },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }), signal: AbortSignal.timeout(15_000) });
    } catch { throw new EmailProviderError("unavailable", "AgentMail did not answer"); }
    if (!response.ok) {
      const status = response.status;
      const code = status === 404 ? "not_found" : status === 429 ? "rate_limited" : status === 400 || status === 422 ? "invalid_request"
        : status >= 500 ? "unavailable" : "rejected";
      throw new EmailProviderError(code, `AgentMail returned ${status}`, status);
    }
    try { return await readBoundedResponseJson<T>(response, 4 * 1024 * 1024); }
    catch { throw new EmailProviderError("unavailable", "AgentMail returned an unreadable response", response.status); }
  }

  async function refuseSuppressed(recipients: readonly string[]) {
    for (const one of recipients) {
      if (await options.isSuppressed(address(one))) throw new EmailProviderError("recipient_suppressed", "a recipient is on the suppression list");
    }
  }

  async function once(key: string, prepare: () => Promise<{ path: string; payload: unknown }>): Promise<EmailProviderSendResult> {
    const scoped = `agentmail:${options.inboxId}:${key}`;
    const claim = await options.ledger.claim(scoped);
    if (claim.state === "done") return claim.result;
    if (claim.state === "pending") throw new EmailProviderError("unavailable", "an earlier send with this key has no known outcome; it is not sent again");
    let request: { path: string; payload: unknown };
    try { request = await prepare(); } catch (error) { await options.ledger.release(scoped); throw error; }
    let sent: Wire;
    try { sent = await call<Wire>(request.path, request.payload); }
    catch (error) {
      // A 4xx says nothing was sent. Anything else may have been, so the claim stays.
      const status = error instanceof EmailProviderError ? error.status : undefined;
      if (status !== undefined && status >= 400 && status < 500) await options.ledger.release(scoped);
      throw error;
    }
    const result = { messageId: String(sent.message_id), threadId: sent.thread_id ?? null, status: "sent" };
    await options.ledger.complete(scoped, result);
    return result;
  }

  return {
    backend: "agentmail",
    async listMessages({ inboxId, limit, cursor }) {
      own(inboxId);
      const query = new URLSearchParams({ limit: String(limit ?? 20), ...(cursor ? { page_token: cursor } : {}) });
      const page = await call<{ messages?: Wire[]; next_page_token?: string }>(`/messages?${query}`);
      return { items: (page.messages ?? []).map(message), nextCursor: page.next_page_token || null };
    },
    async getMessage(messageId) {
      try { return message(await call<Wire>(`/messages/${encodeURIComponent(messageId)}`)); }
      catch (error) { if (error instanceof EmailProviderError && error.code === "not_found") return null; throw error; }
    },
    async createDraft(inboxId, draft) {
      own(inboxId);
      const made = await call<Wire>("/drafts", { ...body(draft), ...(draft.inReplyTo ? { in_reply_to: draft.inReplyTo } : {}) });
      return { draftId: String(made.draft_id) };
    },
    sendDraft(draftId, idempotencyKey) {
      const path = `/drafts/${encodeURIComponent(draftId)}`;
      return once(idempotencyKey, async () => {
        const draft = await call<Wire>(path);
        await refuseSuppressed([...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])]);
        return { path: `${path}/send`, payload: {} };
      });
    },
    async sendMessage(inboxId, draft, idempotencyKey) {
      own(inboxId);
      return once(idempotencyKey, async () => {
        await refuseSuppressed([...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])]);
        return draft.inReplyTo
          ? { path: `/messages/${encodeURIComponent(draft.inReplyTo)}/reply`, payload: body(draft) }
          : { path: "/messages/send", payload: body(draft) };
      });
    },
  };
}
