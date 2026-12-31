// D12b.8.5 Naelao Email adapter for the EmailProvider contract. It calls the public /v1 API through a
// request-level transport, so a caller passes a service-binding fetch (`(request) => binding.fetch(request)`)
// and the inbox-scoped API key. The adapter holds no database handle and no tenant id of its own.
import { EmailProviderError, type EmailProvider, type EmailProviderDraftInput, type EmailProviderMessage, type EmailProviderPage, type EmailProviderSendResult } from "./provider.js";

export type NaelaoTransport = (request: Request) => Promise<Response>;

export interface NaelaoProviderOptions {
  transport: NaelaoTransport;
  apiKey: string;
  /** Origin used for the request URLs. The binding ignores it; tests can use any origin. */
  origin?: string;
}

interface WireMessage {
  id: string;
  inbox_id: string;
  thread_id: string | null;
  direction: string;
  from: string | null;
  to?: string[];
  cc?: string[];
  subject: string;
  received_at: string | null;
  text?: string;
}

const toMessage = (w: WireMessage): EmailProviderMessage => ({
  id: w.id,
  inboxId: w.inbox_id,
  threadId: w.thread_id,
  direction: w.direction,
  from: w.from,
  to: w.to ?? [],
  cc: w.cc ?? [],
  subject: w.subject,
  receivedAt: w.received_at,
  ...(w.text !== undefined ? { text: w.text } : {}),
});

function wireDraft(draft: EmailProviderDraftInput): Record<string, unknown> {
  return {
    to: draft.to,
    ...(draft.cc ? { cc: draft.cc } : {}),
    ...(draft.bcc ? { bcc: draft.bcc } : {}),
    subject: draft.subject,
    ...(draft.text !== undefined ? { text: draft.text } : {}),
    ...(draft.html !== undefined ? { html: draft.html } : {}),
    ...(draft.inReplyTo ? { in_reply_to_message_id: draft.inReplyTo } : {}),
  };
}

export function createNaelaoEmailProvider(options: NaelaoProviderOptions): EmailProvider {
  const origin = options.origin ?? "https://email.internal";
  const headers = { authorization: `Bearer ${options.apiKey}` };

  async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
    const init: RequestInit = {
      method,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    return options.transport(new Request(`${origin}${path}`, init));
  }

  async function failure(response: Response): Promise<EmailProviderError> {
    const json = await response.json().catch(() => null) as { error_code?: unknown; message?: unknown } | null;
    const code = typeof json?.error_code === "string" ? json.error_code
      : response.status === 404 ? "not_found"
        : response.status === 429 ? "rate_limited"
          : response.status >= 500 ? "unavailable" : "rejected";
    const message = typeof json?.message === "string" ? json.message : `naelao_email_http_${response.status}`;
    return new EmailProviderError(code, message, response.status);
  }

  async function data<T>(response: Response): Promise<T> {
    if (!response.ok) throw await failure(response);
    const json = await response.json() as { data: T };
    return json.data;
  }

  return {
    backend: "naelao_email",

    async listMessages({ inboxId, limit, cursor, query: search }) {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set("limit", String(limit));
      if (cursor) query.set("cursor", cursor);
      if (search) query.set("q", search);
      const qs = query.toString();
      const suffix = qs ? `?${qs}` : "";
      const response = await call("GET", `/v1/inboxes/${encodeURIComponent(inboxId)}/messages${suffix}`);
      if (!response.ok) throw await failure(response);
      const json = await response.json() as { data: WireMessage[]; next_cursor: string | null };
      const page: EmailProviderPage<EmailProviderMessage> = { items: json.data.map(toMessage), nextCursor: json.next_cursor ?? null };
      return page;
    },

    async getMessage(messageId) {
      const response = await call("GET", `/v1/messages/${encodeURIComponent(messageId)}`);
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      return toMessage(await data<WireMessage>(response));
    },

    async createDraft(inboxId, draft) {
      const created = await data<{ id: string }>(await call("POST", `/v1/inboxes/${encodeURIComponent(inboxId)}/drafts`, wireDraft(draft)));
      return { draftId: created.id };
    },

    async sendDraft(draftId, idempotencyKey) {
      const sent = await data<{ message_id: string; thread_id: string | null; status: string }>(
        await call("POST", `/v1/drafts/${encodeURIComponent(draftId)}/send`, undefined, { "idempotency-key": idempotencyKey }),
      );
      return toSendResult(sent);
    },

    async sendMessage(inboxId, draft, idempotencyKey) {
      const sent = await data<{ message_id: string; thread_id: string | null; status: string }>(
        await call("POST", `/v1/inboxes/${encodeURIComponent(inboxId)}/messages/send`, wireDraft(draft), { "idempotency-key": idempotencyKey }),
      );
      return toSendResult(sent);
    },
  };
}

function toSendResult(sent: { message_id: string; thread_id: string | null; status: string }): EmailProviderSendResult {
  return { messageId: sent.message_id, threadId: sent.thread_id, status: sent.status };
}
