/**
 * D12.M5.4 SMS opt-out. A whole message of STOP (or a synonym) from a number stops every text to it from
 * that business number until it sends START. The carrier sends its own confirmation and HELP reply; this is
 * the local block, so a reply is never even attempted.
 */
const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"]);
const START_WORDS = new Set(["START", "UNSTOP"]);

export function smsKeyword(text: string): "stop" | "start" | null {
  const word = text.trim().replace(/[.!]+$/, "").toUpperCase();
  return STOP_WORDS.has(word) ? "stop" : START_WORDS.has(word) ? "start" : null;
}

/** Applies a STOP or START the person texted to the business number `sender`. */
export async function applySmsKeyword(db: D1Database, sender: string, recipient: string, keyword: "stop" | "start"): Promise<void> {
  await db.prepare(keyword === "stop"
    ? "INSERT OR IGNORE INTO assistant_sms_suppressions(sender_number,recipient_number) VALUES(?,?)"
    : "DELETE FROM assistant_sms_suppressions WHERE sender_number=? AND recipient_number=?").bind(sender, recipient).run();
}

export async function smsOptedOut(db: D1Database, sender: string, recipient: string): Promise<boolean> {
  return !!await db.prepare("SELECT 1 AS found FROM assistant_sms_suppressions WHERE sender_number=? AND recipient_number=?")
    .bind(sender, recipient).first();
}
