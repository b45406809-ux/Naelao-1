// D20.M3.2 broadcast audience. Every internal broadcast names who may receive it. A missing audience
// keeps the existing Space-wide fan-out (every current caller emits Space-scoped events); any other
// audience is matched against the socket identity, and a socket without a user id receives only
// Space-wide events.
import type { WsSessionMeta } from "./session-meta";

export const MAX_AUDIENCE_USER_IDS = 500;

export type BroadcastAudience =
  | { kind: "space" }
  | { kind: "bot_owner"; ownerUserId: string }
  | { kind: "chat_participants"; userIds: string[] }
  | { kind: "user"; userId: string };

export type AudienceParseResult = { ok: true; audience: BroadcastAudience } | { ok: false; reason: string };

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

export function parseBroadcastAudience(raw: unknown): AudienceParseResult {
  if (raw === undefined || raw === null) return { ok: true, audience: { kind: "space" } };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "audience_invalid" };
  const record = raw as Record<string, unknown>;
  switch (record.kind) {
    case "space":
      return { ok: true, audience: { kind: "space" } };
    case "bot_owner":
      return isId(record.ownerUserId) ? { ok: true, audience: { kind: "bot_owner", ownerUserId: record.ownerUserId } } : { ok: false, reason: "audience_invalid" };
    case "user":
      return isId(record.userId) ? { ok: true, audience: { kind: "user", userId: record.userId } } : { ok: false, reason: "audience_invalid" };
    case "chat_participants": {
      const ids = record.userIds;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_AUDIENCE_USER_IDS || !ids.every(isId)) {
        return { ok: false, reason: "audience_invalid" };
      }
      return { ok: true, audience: { kind: "chat_participants", userIds: [...new Set(ids as string[])] } };
    }
    default:
      return { ok: false, reason: "audience_invalid" };
  }
}

/** True when a socket with `meta` may receive an event for `spaceId` addressed to `audience`. */
export function socketMayReceive(meta: WsSessionMeta | undefined, spaceId: string, audience: BroadcastAudience): boolean {
  if (!meta || meta.spaceId !== spaceId) return false;
  // A socket opened from the public router path only gets what is addressed to its own user by name.
  if (meta?.receiveOnly && audience.kind === "space") return false;
  if (audience.kind === "space") return true;
  if (!meta.userId) return false;
  switch (audience.kind) {
    case "bot_owner":
      return meta.userId === audience.ownerUserId;
    case "user":
      return meta.userId === audience.userId;
    case "chat_participants":
      return audience.userIds.includes(meta.userId);
  }
}
