// D15-04: Desk Drop server policy. Pure helpers that the Desk Drop route calls: a bounded
// challenge body (D15.M5.1), a per-IP sliding-window limit (D15.M5.1) and the phone YES/NO
// confirmation that must succeed before a ticket is issued (D15.M5.2). State is in memory, so a
// production deployment must back the limiter and the confirmations with D1 or a Durable Object.

export const DESK_DROP_CHALLENGE_MAX_BYTES = 1024;

export type BoundedBody<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 413; error_code: "bad_request" | "payload_too_large" };

/** Reads a JSON body only after checking its UTF-8 size, so oversized bodies are never parsed. */
export function readBoundedChallengeBody(text: string, maxBytes: number = DESK_DROP_CHALLENGE_MAX_BYTES): BoundedBody<Record<string, unknown>> {
  if (new TextEncoder().encode(text).byteLength > maxBytes) return { ok: false, status: 413, error_code: "payload_too_large" };
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, status: 400, error_code: "bad_request" };
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error_code: "bad_request" };
  }
}

export interface RateLimitDecision { allowed: boolean; retryAfterSeconds: number }

/** Sliding-window limit keyed by client IP. In memory: one isolate only. */
export function createChallengeRateLimiter(options: { limit: number; windowMs: number }) {
  const hits = new Map<string, number[]>();
  return {
    hit(key: string, now: number): RateLimitDecision {
      const recent = (hits.get(key) ?? []).filter(at => at > now - options.windowMs);
      if (recent.length >= options.limit) {
        hits.set(key, recent);
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + options.windowMs - now) / 1000)) };
      }
      recent.push(now);
      hits.set(key, recent);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

export interface RequesterDevice { coarseLocation: string; device: string }
export type ConfirmationReply = "confirmed" | "denied" | "awaiting" | "already_answered" | "expired" | "unknown";

/** Phone confirmation. A ticket is allowed only after the owner replies YES within the TTL. */
export function createOwnerConfirmations(options: { ttlMs: number }) {
  type Entry = { state: "pending" | "confirmed" | "denied" | "expired"; expiresAt: number };
  const entries = new Map<string, Entry>();
  return {
    request(challengeId: string, device: RequesterDevice, now: number): { question: string; expiresAt: number } {
      const expiresAt = now + options.ttlMs;
      entries.set(challengeId, { state: "pending", expiresAt });
      const question = `Open on this device? Requested from ${device.coarseLocation} on ${device.device}. Reply YES to confirm or NO to refuse.`;
      return { question, expiresAt };
    },
    reply(challengeId: string, text: string, now: number): ConfirmationReply {
      const entry = entries.get(challengeId);
      if (!entry) return "unknown";
      if (entry.state === "pending" && now >= entry.expiresAt) entry.state = "expired";
      if (entry.state === "expired") return "expired";
      if (entry.state !== "pending") return "already_answered";
      const answer = text.trim().toUpperCase();
      if (answer === "YES") { entry.state = "confirmed"; return "confirmed"; }
      if (answer === "NO") { entry.state = "denied"; return "denied"; }
      return "awaiting";
    },
    ticketAllowed(challengeId: string, now: number): boolean {
      const entry = entries.get(challengeId);
      return !!entry && entry.state === "confirmed" && now < entry.expiresAt;
    },
  };
}
