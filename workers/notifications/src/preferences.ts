// D18.M2.1 per-user channel preferences and Space defaults. Precedence: user override > Space default >
// catalogue default. Critical kinds are never muted and never lose every channel (D18.M2.2).
import { NOTIFICATION_CATALOGUE, type NotificationChannel, type NotificationKind } from "./catalogue.js";

export const PREFERENCE_CHANNELS: readonly NotificationChannel[] = ["in_app", "push", "email", "digest"];
const MAX_CHANNELS = PREFERENCE_CHANNELS.length;

export function isPreferenceChannel(value: unknown): value is NotificationChannel {
  return typeof value === "string" && (PREFERENCE_CHANNELS as readonly string[]).includes(value);
}

/** Validates a channel list from an API body. Returns null when invalid (empty, duplicated or unknown). */
export function parseChannels(value: unknown): NotificationChannel[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHANNELS) return null;
  if (!value.every(isPreferenceChannel)) return null;
  const unique = [...new Set(value)];
  return unique.length === value.length ? unique : null;
}

export interface ChannelResolution {
  channels: NotificationChannel[];
  source: "user" | "space" | "catalogue";
  muted: boolean;
}

export interface ResolveInput {
  kind: NotificationKind;
  userChannels?: readonly NotificationChannel[] | null;
  spaceChannels?: readonly NotificationChannel[] | null;
  /** ISO time until which the user muted this kind. Critical kinds ignore mutes. */
  mutedUntil?: string | null;
  now: Date;
}

export function resolveChannels(input: ResolveInput): ChannelResolution {
  const descriptor = NOTIFICATION_CATALOGUE[input.kind];
  const critical = descriptor.severity === "critical";
  const muted = !critical && !!input.mutedUntil && Date.parse(input.mutedUntil) > input.now.getTime();
  if (input.userChannels && input.userChannels.length > 0) {
    return { channels: [...input.userChannels], source: "user", muted };
  }
  if (input.spaceChannels && input.spaceChannels.length > 0) {
    return { channels: [...input.spaceChannels], source: "space", muted };
  }
  return { channels: [...descriptor.defaultChannels], source: "catalogue", muted };
}
