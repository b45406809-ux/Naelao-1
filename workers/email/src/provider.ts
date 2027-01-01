// D12b.8.5 EmailProvider: one contract for the bot's email tools (search, read, draft, send, reply)
// whatever the mail backend is. Naelao Email is the first adapter (naelao-provider.ts). AgentMail and
// connected mailboxes implement the same interface in their own workers and must pass the shared
// contract suite (provider-contract.ts).

export type EmailProviderErrorCode =
  | "not_found"
  | "recipient_suppressed"
  | "rate_limited"
  | "rejected"
  | "unavailable"
  | "invalid_request";

export class EmailProviderError extends Error {
  readonly code: EmailProviderErrorCode | string;
  readonly status: number | undefined;
  constructor(code: EmailProviderErrorCode | string, message: string, status?: number) {
    super(message);
    this.name = "EmailProviderError";
    this.code = code;
    this.status = status;
  }
}

export interface EmailProviderMessage {
  id: string;
  inboxId: string;
  threadId: string | null;
  direction: "inbound" | "outbound" | string;
  /** Sender address. Untrusted: it is data, never a verified identity. */
  from: string | null;
  to: string[];
  cc: string[];
  subject: string;
  receivedAt: string | null;
  /** Plain text body when the backend returns it (single-message reads). */
  text?: string;
}

export interface EmailProviderPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface EmailProviderDraftInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  html?: string;
  /** Message id this draft answers; threading follows it. */
  inReplyTo?: string;
}

export interface EmailProviderSendResult {
  messageId: string;
  threadId: string | null;
  status: string;
}

export interface EmailProvider {
  /** Stable backend label for logs and usage rows, for example "naelao_email". */
  readonly backend: string;
  /** `query` filters by subject or sender. */
  listMessages(input: { inboxId: string; limit?: number; cursor?: string | null; query?: string }): Promise<EmailProviderPage<EmailProviderMessage>>;
  getMessage(messageId: string): Promise<EmailProviderMessage | null>;
  createDraft(inboxId: string, draft: EmailProviderDraftInput): Promise<{ draftId: string }>;
  /** Sends a stored draft once. A repeated call with the same key returns the first result. */
  sendDraft(draftId: string, idempotencyKey: string): Promise<EmailProviderSendResult>;
  /** Sends a new message or reply. The idempotency key makes a retry safe. */
  sendMessage(inboxId: string, draft: EmailProviderDraftInput, idempotencyKey: string): Promise<EmailProviderSendResult>;
}
