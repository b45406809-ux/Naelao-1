// D18.M1.1 / D18.M1.2 notification catalogue. Every notification kind has a fixed severity, default
// channels and privacy class. The privacy class decides who may receive it: an owner-private kind never
// reaches Space admins (decision 2), and admins only ever see metadata for those.

export type NotificationPrivacyClass = "owner_only" | "space_admins" | "members";
export type NotificationSeverity = "info" | "warning" | "critical";
export type NotificationChannel = "in_app" | "push" | "email" | "digest";

export interface NotificationKindDescriptor {
  severity: NotificationSeverity;
  privacyClass: NotificationPrivacyClass;
  defaultChannels: readonly NotificationChannel[];
}

/** Kinds emitted today. Adding a kind means adding it here first; emitters must use a literal kind. */
export const NOTIFICATION_CATALOGUE = {
  // Email is for app users: sent a few minutes late, once, and they can switch it off.
  approval_requested: { severity: "warning", privacyClass: "space_admins", defaultChannels: ["in_app", "push", "email"] },
  run_failed: { severity: "warning", privacyClass: "owner_only", defaultChannels: ["in_app", "push"] },
  own_key_failed: { severity: "warning", privacyClass: "space_admins", defaultChannels: ["in_app"] },
  inbound_message_blocked: { severity: "warning", privacyClass: "space_admins", defaultChannels: ["in_app"] },
  channel_extension_required: { severity: "info", privacyClass: "space_admins", defaultChannels: ["in_app"] },
  channel_extension_review_required: { severity: "warning", privacyClass: "space_admins", defaultChannels: ["in_app"] },
  status_incident: { severity: "warning", privacyClass: "space_admins", defaultChannels: ["in_app"] },
  channel_extension_session_save_failed: { severity: "critical", privacyClass: "owner_only", defaultChannels: ["in_app", "push", "email"] },
} as const satisfies Record<string, NotificationKindDescriptor>;

export type NotificationKind = keyof typeof NOTIFICATION_CATALOGUE;

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(NOTIFICATION_CATALOGUE, value);
}

export interface NotificationAudience {
  ownerUserId: string;
  /** Space admins, excluding the owner unless listed. */
  adminUserIds: readonly string[];
  memberUserIds: readonly string[];
}

/** Recipients for a kind under its privacy class (D18.M1.2). Owner is always included for owner_only and admins. */
export function resolveRecipients(kind: NotificationKind, audience: NotificationAudience): string[] {
  const privacy = NOTIFICATION_CATALOGUE[kind].privacyClass;
  if (privacy === "owner_only") return [audience.ownerUserId];
  if (privacy === "space_admins") return [...new Set([audience.ownerUserId, ...audience.adminUserIds])];
  return [...new Set([audience.ownerUserId, ...audience.adminUserIds, ...audience.memberUserIds])];
}
