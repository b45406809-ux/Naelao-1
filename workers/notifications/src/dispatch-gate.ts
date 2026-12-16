// D18.8.2 / D18.8.3 dispatch gate for /internal/notify. Pure decision: the caller loads the user's and
// the Space's channel preferences and quiet hours, then refuses or defers the send before provider egress.
//
// Rulings (recorded in the lane report):
// - Critical kinds bypass channel preferences, mutes and quiet hours (R-D18-1: critical never loses every
//   channel; critical is not deferred).
// - web_push keeps its own quiet-hours gate in push-preferences.ts, so this gate does not defer it again.
// - Chat channels have no preference channel in the catalogue, so only quiet hours apply to them.
import { quietWindowEnd, type QuietHours } from "./quiet-hours.js";
import { resolveChannels } from "./preferences.js";
import { NOTIFICATION_CATALOGUE, type NotificationChannel, type NotificationKind } from "./catalogue.js";

export interface DispatchGateInput {
  kind: NotificationKind;
  /** Requested dispatch channel: email, web_push, push, or a chat channel name. */
  channel: string;
  userChannels: readonly NotificationChannel[] | null;
  spaceChannels: readonly NotificationChannel[] | null;
  /** ISO instant until which the user muted this kind. */
  mutedUntil: string | null;
  quiet: QuietHours | null;
  now: Date;
}

export type DispatchGateResult =
  | { allow: true }
  | { allow: false; reason: "channel_not_preferred" | "muted"; deliverAfter?: undefined }
  | { allow: false; reason: "quiet_hours"; deliverAfter: string };

const CHAT_CHANNELS: ReadonlySet<string> = new Set(["slack", "discord", "whatsapp", "telegram"]);

function preferenceChannelFor(channel: string): NotificationChannel | null {
  if (channel === "email") return "email";
  if (channel === "web_push" || channel === "push") return "push";
  return null;
}

export function evaluateDispatchGate(input: DispatchGateInput): DispatchGateResult {
  const critical = NOTIFICATION_CATALOGUE[input.kind].severity === "critical";
  if (critical) return { allow: true };

  // D18.M2.1 precedence (user override > Space default > catalogue default) and mute state come from
  // resolveChannels, the single resolver the preferences API also uses.
  const resolution = resolveChannels({
    kind: input.kind,
    userChannels: input.userChannels,
    spaceChannels: input.spaceChannels,
    mutedUntil: input.mutedUntil,
    now: input.now,
  });
  if (resolution.muted) return { allow: false, reason: "muted" };

  const preferenceChannel = preferenceChannelFor(input.channel);
  if (preferenceChannel && !resolution.channels.includes(preferenceChannel)) {
    return { allow: false, reason: "channel_not_preferred" };
  }

  const quietApplies = input.channel === "email" || CHAT_CHANNELS.has(input.channel);
  if (quietApplies && input.quiet) {
    const end = quietWindowEnd(input.now, input.quiet);
    if (end) return { allow: false, reason: "quiet_hours", deliverAfter: end.toISOString() };
  }

  return { allow: true };
}

export interface DispatchGateContextInput {
  tenantId: string;
  userId: string;
  spaceId: string | null;
  kind: NotificationKind;
  channel: string;
  now: Date;
}

interface PreferenceChannelRow {
  owner_id: string;
  channels_json: string;
  muted_until: string | null;
}

interface QuietRow {
  quiet_enabled: number;
  quiet_start: string;
  quiet_end: string;
  timezone: string;
}

/**
 * Loads the stored preferences for one dispatch and evaluates the gate. Fails open: a read failure
 * (or a database without the expected preference schema) allows the send, which is the behaviour
 * before preferences were enforced at dispatch. Critical kinds never read preferences.
 */
export async function checkDispatchGate(db: D1Database, input: DispatchGateContextInput): Promise<DispatchGateResult> {
  if (NOTIFICATION_CATALOGUE[input.kind].severity === "critical") return { allow: true };
  let userChannels: NotificationChannel[] | null = null;
  let spaceChannels: NotificationChannel[] | null = null;
  let mutedUntil: string | null = null;
  let quiet: QuietHours | null = null;
  try {
    const owners = [input.userId, ...(input.spaceId ? [`space:${input.spaceId}`] : [])];
    const rows = await db.prepare(
      `SELECT owner_id, channels_json, muted_until FROM notification_kind_preferences
        WHERE tenant_id = ? AND kind = ? AND owner_id IN (${owners.map(() => "?").join(", ")})`,
    ).bind(input.tenantId, input.kind, ...owners).all<PreferenceChannelRow>();
    for (const row of rows.results ?? []) {
      const channels = parseStoredChannels(row.channels_json);
      if (row.owner_id === input.userId) {
        userChannels = channels;
        mutedUntil = row.muted_until;
      } else {
        spaceChannels = channels;
      }
    }
    if (input.spaceId) {
      const quietRow = await db.prepare(
        `SELECT quiet_enabled, quiet_start, quiet_end, timezone FROM notification_preferences WHERE space_id = ? AND user_id = ?`,
      ).bind(input.spaceId, input.userId).first<QuietRow>();
      if (quietRow && quietRow.quiet_enabled === 1) {
        quiet = { start: quietRow.quiet_start, end: quietRow.quiet_end, timeZone: quietRow.timezone };
      }
    }
  } catch {
    return { allow: true };
  }
  return evaluateDispatchGate({
    kind: input.kind, channel: input.channel, userChannels, spaceChannels, mutedUntil, quiet, now: input.now,
  });
}

function parseStoredChannels(raw: string): NotificationChannel[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter((c): c is NotificationChannel => c === "in_app" || c === "push" || c === "email" || c === "digest");
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}
