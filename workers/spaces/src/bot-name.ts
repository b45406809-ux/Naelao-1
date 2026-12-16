// D03.M2.1 bot name rule: 1-80 characters after Unicode NFC normalisation, surrounding whitespace trimmed.
// Length counts code points, so an emoji or combining sequence is not split by the limit.
export const BOT_NAME_MAX_CHARS = 80;

export type BotNameResult = { ok: true; name: string } | { ok: false; error_code: "invalid_bot_name"; message: string };

export function normalizeBotName(raw: unknown): BotNameResult {
  if (typeof raw !== "string") return { ok: false, error_code: "invalid_bot_name", message: "Bot name must be a string" };
  const name = raw.normalize("NFC").trim();
  const length = [...name].length;
  if (length === 0) return { ok: false, error_code: "invalid_bot_name", message: "Bot name is required" };
  if (length > BOT_NAME_MAX_CHARS) {
    return { ok: false, error_code: "invalid_bot_name", message: `Bot name must be ${BOT_NAME_MAX_CHARS} characters or fewer` };
  }
  return { ok: true, name };
}
