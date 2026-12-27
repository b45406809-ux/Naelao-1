/**
 * Cross-worker message contracts (NQA05 slice 2).
 *
 * Producers and consumers of these messages live in different workers and declared their own copies of
 * the shape, so a rename or a new required field was invisible to `tsc`. These zod schemas are the single
 * description; `tests/contract/**` parses the real producer output with them and compares the
 * hand-written consumer validators against them.
 *
 * Imported as `@naelao/types/contracts` (NOT re-exported from the package root, so workers that only
 * need the identity types do not bundle zod).
 */
import { z } from "zod";
import { isDunningEventMessage } from "./managed-billing-events.js";
import { NOTIFICATION_ALERT_KINDS } from "./notification-preferences.js";

/** `{ [K]?: T | undefined }` -> `{ [K]?: T }` so the inferred type is usable under `exactOptionalPropertyTypes`. */
export type Normalize<T> = { [K in keyof T]: Exclude<T[K], undefined> };

const ID_MAX = 128;
const boundedText = (max = ID_MAX) => z.string().min(1).max(max);
const safeIdentifier = () => boundedText().regex(/^[A-Za-z0-9._:-]+$/).refine((v) => v !== "." && v !== "..");
const safeHeaderText = () => boundedText().refine((v) => !/[\u0000-\u001f\u007f]/.test(v));

// ── Stream ticket (KV value written by spaces, parsed by /internal/stream-tickets/consume) ─────────────
export const StreamTicketValueSchema = z.object({
  tenant_id: z.string().min(1),
  security_generation: z.number().int().nonnegative().refine(Number.isSafeInteger),
}).strict();
export type StreamTicketValue = z.infer<typeof StreamTicketValueSchema>;

// ── Notifications `/internal/notify` request body ──────────────────────────────────────────────────────
export const NotifyRequestSchema = z.object({
  channel: z.string().optional(),
  space_id: z.string().optional(),
  to: z.string().optional(),
  subject: z.string().optional(),
  body: z.string().optional(),
  html: z.string().optional(),
  reply_to: z.string().optional(),
  message: z.string().optional(),
  actions: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  user_id: z.string().optional(),
  alert_kind: z.enum(NOTIFICATION_ALERT_KINDS).optional(),
  kind: z.string().optional(),
  notification_id: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).optional(),
  installation_id: z.string().optional(),
  provider_connection_id: z.string().optional(),
  thread_ts: z.string().optional(),
  message_thread_id: z.string().optional(),
  reply_to_message_id: z.string().optional(),
  unsubscribe: z.literal("daily_digest").optional(),
  photo: z.object({ base64: z.string(), filename: z.string() }).optional(),
  voice: z.object({ base64: z.string(), filename: z.string() }).optional(),
}).strict();
export type NotifyRequest = z.infer<typeof NotifyRequestSchema>;

// ── Provisioning queue (spaces -> provisioner) ─────────────────────────────────────────────────────────
const provisionCommon = {
  spaceId: safeIdentifier(),
  tenantId: safeIdentifier(),
  spaceTypeId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  spaceName: boundedText(256),
  requestedAt: boundedText(64),
  userId: safeHeaderText().optional(),
};
const ProvisionSchema = z.object({
  type: z.literal("space_provision"),
  ...provisionCommon,
  templateId: boundedText().optional(),
  blueprintId: safeIdentifier().optional(),
  templateIds: z.array(boundedText()).max(100).optional(),
});
// The consumer returns early for deprovision, so template fields are never validated (zod strips them).
const DeprovisionSchema = z.object({ type: z.literal("space_deprovision"), ...provisionCommon });
export const ProvisionMessageSchema = z.discriminatedUnion("type", [ProvisionSchema, DeprovisionSchema]);
export type ProvisionMessage = Normalize<z.infer<typeof ProvisionSchema>> | Normalize<z.infer<typeof DeprovisionSchema>>;

// ── naelao-events queue (spaces | knowledge | workflows | billing -> workflows queue-consumer) ──────────
const SpaceProvisionSchema = z.object({
  type: z.literal("space.provision"),
  spaceId: z.string().min(1), tenantId: z.string().min(1), spaceTypeId: z.string().min(1), orgId: z.string().min(1),
}).passthrough();
const SpaceProvisionedSchema = z.object({
  type: z.literal("space.provisioned"),
  spaceId: z.string().min(1), tenantId: z.string().min(1), orgId: z.string().min(1), timestamp: z.string().min(1),
});
const DataErasureSchema = z.object({
  type: z.literal("data.erasure"),
  orgId: z.string().min(1).max(128),
  requestedBy: z.string().min(1).max(256),
  reason: z.string().max(2000),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
});
const OrgErasedSchema = z.object({
  type: z.literal("org.erased"),
  orgId: z.string().min(1), requestedBy: z.string().min(1), timestamp: z.string().min(1),
});
const KbIngestSchema = z.object({
  type: z.literal("kb.ingest"),
  docId: z.string().min(1), spaceId: z.string().min(1), tenantId: z.string().min(1), projectId: z.string().min(1),
  r2Key: z.string().min(1), title: z.string().min(1), contentType: z.string().min(1),
  requiredRoleRank: z.number().int().min(0).max(50).optional(),
  allowedUserIds: z.array(z.string().min(1).max(256)).max(100).optional(),
});
/** Dunning is validated by the shared guard (one source of truth); the shell only provides the discriminant. */
const DunningShellSchema = z.object({ type: z.literal("dunning") }).passthrough();

export const EventsQueueMessageSchema = z.discriminatedUnion("type", [
  SpaceProvisionSchema, SpaceProvisionedSchema, DataErasureSchema, OrgErasedSchema, KbIngestSchema, DunningShellSchema,
]).superRefine((value, ctx) => {
  if (value.type === "dunning" && !isDunningEventMessage(value)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "dunning requires a stable subscription event identity" });
  }
});
export type EventsQueueMessage = z.infer<typeof EventsQueueMessageSchema>;
export const EVENTS_QUEUE_TYPES = ["space.provision", "space.provisioned", "data.erasure", "org.erased", "kb.ingest", "dunning"] as const;
