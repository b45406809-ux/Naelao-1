// 11.G12: the Space activity log, for owners and admins.
import { apiFetch, type SessionCredentials } from "./core";

export type AuditCategory = "membership" | "permissions" | "approvals" | "jobs" | "billing" | "actions";
export interface AuditEvent {
  id: string;
  category: AuditCategory;
  event_type: string;
  actor_id: string | null;
  at: string;
  detail: Record<string, string | number>;
}
export interface AuditPage { events: AuditEvent[]; next_cursor: string | null; unavailable: AuditCategory[]; truncated?: boolean }
export interface AuditFilter { category?: AuditCategory | undefined; q?: string | undefined; from?: string | undefined; to?: string | undefined }

function auditPath(spaceId: string, filter: AuditFilter, extra: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ limit: "50", ...filter, ...extra })) if (value) query.set(key, value);
  return `/v1/spaces/${encodeURIComponent(spaceId)}/audit-log?${query}`;
}

export function listAuditLog(spaceId: string, session: SessionCredentials, options: AuditFilter & { cursor?: string | undefined } = {}): Promise<AuditPage> {
  return apiFetch<AuditPage>(auditPath(spaceId, {}, options as Record<string, string | undefined>), { session, cache: "no-store" });
}

export function exportAuditLog(spaceId: string, session: SessionCredentials, format: "csv" | "json", filter: AuditFilter): Promise<{ content: string; count: number; truncated: boolean }> {
  return apiFetch(auditPath(spaceId, filter, { export: format }), { session, cache: "no-store" });
}

function botActionSentence(d: AuditEvent["detail"]): string {
  const what = [String(d.action ?? "an action").replace(/[._]/g, " "), d.target].filter(Boolean).join(" ");
  const outcome: Record<string, string> = {
    done: `A bot did: ${what}`,
    failed: `A bot tried and failed: ${what}`,
    refused: `A bot was refused: ${what}`,
    waiting: `A bot asked before: ${what}`,
    started: `A bot started, no result recorded: ${what}`,
    used: `A bot read from ${d.target ?? "a connected app"}`,
  };
  return outcome[String(d.outcome)] ?? `Bot action: ${what}`;
}

/** One plain sentence per event. `person` turns a member id into a name. */
export function auditSentence(event: AuditEvent, person: (id: string) => string): string {
  const d = event.detail;
  const who = (key: string) => typeof d[key] === "string" ? person(d[key] as string) : "A member";
  const job = d.job ? `: ${d.job}` : "";
  const app = d.app ?? "an app";
  const plan = d.plan ?? "paid";
  if (event.event_type === "bot_action") return botActionSentence(d);
  const words: Record<string, string> = {
    member_invited: `Invite sent${d.role ? ` (${d.role})` : ""}`,
    member_invitation_accepted: "Invite accepted",
    member_invitation_revoked: "Invite cancelled",
    space_member_removed: `${who("end_user_id")} was removed`,
    space_member_suspended: `${who("end_user_id")} was suspended`,
    space_member_left: `${who("end_user_id")} left`,
    space_member_role_changed: `${who("end_user_id")}'s role changed from ${d.from} to ${d.to}`,
    space_ownership_offered: `Ownership offered to ${who("to_end_user_id")}`,
    space_ownership_transferred: `Ownership moved to ${who("to_end_user_id")}`,
    space_ownership_cancelled: "Ownership offer cancelled",
    space_department_lead_changed: "A team lead changed",
    space_chat_retention_changed: "How long chats are kept changed",
    bot_app_permission_changed: `What a bot may do with ${app} changed to ${String(d.to ?? "").replace(/_/g, " ")}`,
    connector_permission_created: `${app} was connected`,
    connector_permission_deleted: `${app} was disconnected`,
    connector_permission_scope_denied: `A call to ${app} was refused: not allowed`,
    connector_permission_dlp_denied: `A call to ${app} was refused: private data`,
    approval_requested: "A bot asked for approval",
    approval_resolved: "An approval was answered",
    approval_approved: "A request was approved",
    approval_rejected: "A request was refused",
    approval_answered: "A bot's question was answered",
    approval_used: "A bot used an approval",
    billing_template_purchased: "A paid template was bought",
    billing_template_charged_twice: "A template was charged twice",
    billing_template_refunded: "A refund was reported for a template",
    billing_template_payment: "Payment received for a template subscription",
    billing_template_payment_refunded: "A refund was reported for a template subscription",
    billing_checkout_started: `Checkout opened for the ${plan} plan`,
    billing_payment_success: `Payment received for the ${plan} plan`,
    billing_payment_failed: `Payment failed for the ${plan} plan`,
    billing_refund_issued: `Refund for the ${plan} plan`,
    billing_subscription_created: `${plan} plan subscription started`,
    billing_subscription_updated: `${plan} plan subscription changed`,
    billing_subscription_cancelled: `${plan} plan subscription cancelled`,
    billing_subscription_expired: `${plan} plan subscription ended`,
    billing_subscription_paused: `${plan} plan subscription paused`,
    billing_subscription_resumed: `${plan} plan subscription resumed`,
    job_run_completed: `Scheduled run finished${job}`,
    job_run_failed: `Scheduled run failed${job}`,
    job_run_skipped: `Scheduled run skipped, the bot was busy${job}`,
    job_schedule_created: `Schedule created${job}`,
    job_schedule_changed: `Schedule changed${job}`,
    space_billing_plan_changed: `Plan changed from ${d.from} to ${d.to}`,
  };
  const known = words[event.event_type];
  if (known) return known;
  const plain = event.event_type.replace(/^space_/, "").replace(/[._]/g, " ");
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}
