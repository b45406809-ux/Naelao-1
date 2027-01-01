// A server code in words. The codes people see often are translated; any other reads as its own words.
import { t as st } from "@/lib/i18n/screens/words";

const CODES = ["active", "pending", "published", "not_published", "uncertain", "conflicted", "passed", "failed", "completed", "succeeded", "running", "queued", "processing", "cancelled", "suspended", "disabled", "revoked", "error", "held", "settled", "released", "expired", "verified", "unverified", "unavailable", "available", "unknown", "past_due", "approved", "rejected", "stopped", "deleted", "awaiting_approval"] as const;

export function codeWords(code: string): string {
  const known = CODES.find((one) => one === code);
  if (known) return st(`words.code.${known}`);
  const text = code.replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
