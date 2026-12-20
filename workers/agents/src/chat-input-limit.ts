/**
 * The largest single chat message a person can send to a bot.
 *
 * It is the same cap the Spaces worker already enforces on every stored message
 * (`SpaceDO.MAX_MESSAGE_CONTENT_BYTES`, 128 KiB of UTF-8). The Shell persists the message there
 * before it dispatches the run, so any lower run-side limit meant the message was saved and then
 * refused by `/agent/run` ("goal must not exceed 10,000 characters"). Measured in UTF-8 bytes,
 * not UTF-16 code units, so Arabic, CJK and emoji text get the same byte allowance the store
 * gives them.
 *
 * 128 KiB is about 41,000 estimated tokens at the reasoner budget's 3.2 bytes per token: roughly
 * 4 percent of the 1,048,576-token GLM 5.3 Flash window (`MODEL_CONTEXT_WINDOWS`), and well inside
 * every allowed model's window. The reasoner adds this message on top of its fixed per-call
 * context allowance (`request-context-budget.ts`), so a long paste is never trimmed away by the
 * platform's own context guard.
 */
export const MAX_CHAT_INPUT_BYTES = 131_072;

const encoder = new TextEncoder();

export function chatInputBytes(text: string): number {
  return encoder.encode(text).byteLength;
}

export function chatInputTooLarge(text: string): boolean {
  // Cheap first: one UTF-16 unit is at most 3 UTF-8 bytes, so short text never needs encoding.
  if (text.length * 3 <= MAX_CHAT_INPUT_BYTES) return false;
  return chatInputBytes(text) > MAX_CHAT_INPUT_BYTES;
}

export const CHAT_INPUT_LIMIT_MESSAGE =
  `Messages are limited to ${MAX_CHAT_INPUT_BYTES.toLocaleString("en-US")} bytes (128 KB). Attach longer text as a file instead.`;
