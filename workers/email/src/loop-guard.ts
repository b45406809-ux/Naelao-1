/**
 * Auto-reply and loop guard for inbound mail (spec D12b.M1.6).
 *
 * Pure functions: the caller passes the parsed header list and the envelope sender. The agents
 * email→chat path uses these to decide whether a message may trigger a bot reply.
 */

export interface MailHeader {
  key: string;
  value: string;
}

export interface AutoReplyInput {
  headers: MailHeader[];
  /** Envelope/header sender address; empty string means a null sender. */
  from: string;
}

export interface AutoReplyVerdict {
  autoReply: boolean;
  reason?: string;
}

/** Marker placed on every bot reply (RFC 3834). Also classified as auto-generated on receipt. */
export const BOT_REPLY_HEADER = "auto-replied";

/** Per-thread cap on bot replies within one hour (spec D12b.M1.6, proposed value). */
export const MAX_BOT_REPLIES_PER_THREAD_PER_HOUR = 3;

const AUTO_PRECEDENCE = new Set(["bulk", "junk", "list", "auto_reply"]);
const NON_HUMAN_LOCAL_PARTS = new Set(["mailer-daemon", "postmaster"]);

function headerValues(headers: MailHeader[], name: string): string[] {
  const wanted = name.toLowerCase();
  return headers.filter((h) => h.key.trim().toLowerCase() === wanted).map((h) => h.value.trim());
}

/**
 * Decide whether a message must NOT receive an automatic reply.
 * Fails closed for any present Auto-Submitted value other than "no" (RFC 3834 section 5).
 */
export function classifyAutoReply(input: AutoReplyInput): AutoReplyVerdict {
  for (const value of headerValues(input.headers, "auto-submitted")) {
    const token = value.split(";")[0]!.trim().toLowerCase();
    if (token !== "no") return { autoReply: true, reason: "auto_submitted" };
  }
  for (const value of headerValues(input.headers, "precedence")) {
    if (AUTO_PRECEDENCE.has(value.toLowerCase())) return { autoReply: true, reason: "precedence" };
  }
  if (headerValues(input.headers, "list-id").length > 0) return { autoReply: true, reason: "list_id" };
  if (headerValues(input.headers, "return-path").some((value) => value.replace(/\s+/g, "") === "<>")) {
    return { autoReply: true, reason: "null_return_path" };
  }
  const sender = input.from.trim().toLowerCase();
  if (sender === "") return { autoReply: true, reason: "null_sender" };
  const local = sender.split("@")[0] ?? "";
  if (NON_HUMAN_LOCAL_PARTS.has(local)) return { autoReply: true, reason: "system_sender" };
  return { autoReply: false };
}

/** Headers to add to every bot-generated reply. */
export function botReplyHeaders(): Record<string, string> {
  return { "Auto-Submitted": BOT_REPLY_HEADER };
}

/** True while the thread has used fewer than the hourly bot-reply budget. */
export function botReplyAllowed(repliesInLastHour: number): boolean {
  return repliesInLastHour < MAX_BOT_REPLIES_PER_THREAD_PER_HOUR;
}

/** How soon after our reply an answer has to arrive to look like a machine's. */
const INSTANT_ANSWER_MS = 60_000;

/**
 * A responder that sends none of the RFC 3834 headers still gives itself away: it answers within seconds, again and
 * again. True once a third such answer arrives (spec B12: at most 3 messages back and forth in a thread).
 * `times` are one thread's messages of the last day, oldest first, ending with the one that just arrived.
 */
export function looksLikeMachineLoop(times: Array<{ direction: string; at: number }>): boolean {
  let instant = 0;
  for (let index = 1; index < times.length; index += 1) {
    const before = times[index - 1]!, now = times[index]!;
    if (now.direction === "inbound" && before.direction === "outbound" && now.at - before.at <= INSTANT_ANSWER_MS) instant += 1;
  }
  return instant >= MAX_BOT_REPLIES_PER_THREAD_PER_HOUR;
}
