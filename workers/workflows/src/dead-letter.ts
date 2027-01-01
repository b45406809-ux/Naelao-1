// D21-08: messages that used up their retries are stored for operator review before the queue drops them.
import { errorLabel } from "@naelao/http";
import type { Env } from "./env.js";

export async function storeDeadLetter(message: Message<unknown>, env: Env): Promise<void> {
  const body = (message.body ?? {}) as { type?: string; message_type?: string };
  const type = body.type ?? body.message_type ?? "unknown";
  try {
    await env.PLATFORM_DB.prepare(
      `INSERT OR IGNORE INTO platform_failures (id, message_type, payload_json, failure_reason, failed_at, retry_count, reviewed)
       VALUES (?, ?, ?, ?, ?, 0, 0)`,
    ).bind(`dlq:${message.id}`, type, JSON.stringify(message.body ?? null), `DLQ: exhausted retries for message type=${type}`, new Date().toISOString()).run();
    console.error(`[dlq] permanent failure message_id=${message.id} type=${type}`);
    message.ack();
  } catch (error) {
    console.error(`[dlq] could not store message_id=${message.id}: ${errorLabel(error)}`);
    message.retry();
  }
}
