import type { AssistantMailMessage } from "@/lib/api";

export type UnifiedInboxSource = "assistant";

export type UnifiedInboxMessage = {
  key: string;
  source: UnifiedInboxSource;
  scopeId: string;
  messageId: string;
  subject: string;
  sender: string;
  recipient: string;
  createdAt: string;
  summary: string;
  raw: Record<string, unknown>;
};

type ProviderRecord = Record<string, unknown>;

export function assistantInboxMessages(
  messages: AssistantMailMessage[],
  mailboxId: string
): UnifiedInboxMessage[] {
  return messages
    .filter((message) => typeof message.id === "string" && message.id.length > 0)
    .map((message) => ({
      key: `assistant:${encodeURIComponent(mailboxId)}:${encodeURIComponent(message.id)}`,
      source: "assistant",
      scopeId: mailboxId,
      messageId: message.id,
      subject: message.subject || "(no subject)",
      sender: message.sender || "",
      recipient: message.recipient || "",
      createdAt: message.created_at || "",
      summary: message.status || message.direction || "",
      raw: message as unknown as ProviderRecord,
    }));
}

export function sortUnifiedInboxMessages(
  messages: UnifiedInboxMessage[]
): UnifiedInboxMessage[] {
  return [...messages].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime))
      return rightTime - leftTime;
    if (Number.isFinite(leftTime)) return -1;
    if (Number.isFinite(rightTime)) return 1;
    return left.key.localeCompare(right.key);
  });
}
