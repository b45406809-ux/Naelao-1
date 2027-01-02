import type { AppToolResult } from "../app-tools";
import type { SpaceSummary } from "./businesses";
import { pollRun } from "./chats";
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

// ── Approvals — the things an agent is waiting on you for ────────────────────
//
// A gated action opens a request and does NOT run; the agent parks it and carries on with the
// rest of the task. Until this existed there was no way to answer one from the product at all,
// so every parked action sat until it expired — the feature was real end to end except for the
// one step that needs a person.

export interface PendingApproval {
  id: string;
  run_id: string;
  session_id: string;
  tool_name: string;
  /** JSON string of the arguments the agent wants to run with — shown so a decision is informed. */
  tool_input: string;
  action_description: string;
  status: "pending" | "approved" | "rejected" | "timeout" | "expired";
  reject_reason: string | null;
  created_at: string;
  expires_at: number;
  kind?: "approval" | "question";
  question?: string | null;
  options_json?: string | null;
  questions_json?: string | null;
  answer?: string | null;
}

/** Every open request in this space. The list is space-wide — the session in the path is only
 *  there because that's where the route lives. */
export async function listApprovals(spaceId: string, session: SessionCredentials): Promise<PendingApproval[]> {
  const res = await apiFetch<{ approvals: PendingApproval[] }>(
    `/v1/spaces/${spaceId}/sessions/inbox/approvals`,
    { session }
  );
  return (res.approvals ?? []).filter((a) => a.status === "pending");
}

/** The ids still waiting in this space, or null when there are more than one page of them. */
export async function openApprovalIds(spaceId: string, session: SessionCredentials): Promise<Set<string> | null> {
  const res = await apiFetch<{ approvals?: PendingApproval[]; has_more?: boolean }>(`/v1/spaces/${spaceId}/sessions/inbox/approvals`, { session });
  return res.has_more || !res.approvals ? null : new Set(res.approvals.filter((a) => a.status === "pending").map((a) => a.id));
}

/** An approval tagged with its Space — see listAllApprovals's own header for
 *  why this exists. */
export interface PendingApprovalWithSpace extends PendingApproval {
  space_id: string;
  space_name: string;
}

/** Approvals belong to a single Space (HITLApprovalDO is addressed `hitl:{spaceId}`), but the
 *  sidebar badge and Approvals page should cover every Space the user can access, not just the
 *  active one. Otherwise a gated action parked in one Space would be invisible while using
 *  another: no badge and no entry in the approvals list.
 *
 *  A small parallel fan-out is appropriate here because the user can only create a plan-limited
 *  number of Spaces. Launchpad's product root is an account entry point, not a user Space. */
export async function listAllApprovals(
  _productSpaceId: string,
  _productName: string,
  spaces: SpaceSummary[],
  session: SessionCredentials
): Promise<PendingApprovalWithSpace[]> {
  const targets = spaces.map((space) => ({ id: space.id, name: space.name }));
  const results = await Promise.allSettled(
    targets.map(async (t) => {
      const items = await listApprovals(t.id, session);
      return items.map((a) => ({ ...a, space_id: t.id, space_name: t.name }));
    })
  );
  return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

export async function approveAction(spaceId: string, approvalId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}/approve`, { method: "PUT", session });
}

export async function rejectAction(
  spaceId: string,
  approvalId: string,
  reason: string,
  session: SessionCredentials
): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}/reject`, {
    method: "PUT",
    body: JSON.stringify({ reason }),
    session,
  });
}

/** What handleResumeRun's own continuation pass is called, once it's started — lets the chat
 *  surface attach to it via the SAME pollRun/streamRun machinery an ordinary run uses, instead of
 *  only learning the answer on reload with no activity trail. `resumed_run_id` is null until the
 *  continuation has actually begun (it's recorded the moment it's minted, ahead of it finishing). */
/** Returns an app tool's result to the paused run; the reply names the continuation run once it exists. */
export async function submitAppToolResult(
  spaceId: string,
  sessionId: string,
  callId: string,
  result: AppToolResult,
  session: SessionCredentials
): Promise<{ resumed_run_id: string | null }> {
  const res = await apiFetch<{ resumed_run_id?: string | null }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/app-tools/results`,
    { method: "POST", body: JSON.stringify({ call_id: callId, ...result }), session, timeoutMs: 30_000, retries: 0 }
  );
  return { resumed_run_id: res.resumed_run_id ?? null };
}

export async function getApprovalResumeStatus(
  spaceId: string,
  approvalId: string,
  session: SessionCredentials
): Promise<{ resumed_run_id: string | null; resume_status: string | null }> {
  const res = await apiFetch<{ resumed_run_id?: string | null; resume_status?: string | null }>(
    `/v1/spaces/${spaceId}/sessions/inbox/approvals/${approvalId}`,
    { session }
  );
  return { resumed_run_id: res.resumed_run_id ?? null, resume_status: res.resume_status ?? null };
}

// ── Notifications — what the assistant/its agents surface for a human to see ─
//
// Distinct from approvals: a notification doesn't necessarily need a decision (a run failed, a
// connector needs setup) — it just needs to be SEEN. Reading the list here does not mark
// anything read; call markNotificationRead explicitly (mirrors the approvals inbox's own
// explicit approve/reject, not an implicit "viewed it" side effect).

export interface AppNotification {
  id: string;
  space_id: string;
  project_id: string | null;
  kind: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  source_agent_id: string | null;
  related_id: string | null;
  status: "unread" | "read";
  read_at: string | null;
  delivered_at: string | null;
  created_at: string;
}

export async function listNotifications(
  spaceId: string,
  session: SessionCredentials,
  opts?: { status?: "unread" | "read"; limit?: number; projectId?: string | null | undefined }
): Promise<AppNotification[]> {
  const params = new URLSearchParams();
  if (opts?.status) params.set("status", opts.status);
  if (opts?.projectId) params.set("project_id", opts.projectId);
  params.set("limit", String(opts?.limit ?? 50));
  const res = await apiFetch<{ data: AppNotification[] }>(
    `/v1/spaces/${spaceId}/notifications?${params.toString()}`,
    { session }
  );
  return res.data ?? [];
}

export async function markNotificationRead(spaceId: string, notificationId: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/notifications`, {
    method: "POST",
    body: JSON.stringify({ action: "mark_read", notification_id: notificationId }),
    session,
  });
}

export interface BrowserPushConfig { enabled: boolean; publicKey?: string }
export async function getBrowserPushConfig(spaceId: string, session: SessionCredentials): Promise<BrowserPushConfig> {
  return apiFetch<BrowserPushConfig>(`/v1/spaces/${spaceId}/push-notifications`, { session });
}
export async function saveBrowserPushSubscription(spaceId: string, subscription: PushSubscriptionJSON, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/push-notifications`, {
    method: "PUT", body: JSON.stringify({ subscription }), session,
  });
}
export async function removeBrowserPushSubscription(spaceId: string, endpoint: string, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/push-notifications`, {
    method: "DELETE", body: JSON.stringify({ endpoint }), session,
  });
}

// Per-user notification preferences in one Space (Activity page): which browser alerts are pushed,
// quiet hours, and the in-app daily digest. Defaults (nothing saved) push every alert.
export type NotificationAlertKind = "decision" | "failure" | "sign_in" | "credits" | "routine" | "mention";
export interface NotificationPreferences {
  alerts: Record<NotificationAlertKind, boolean>;
  quiet_hours: { enabled: boolean; start: string; end: string };
  digest: { enabled: boolean; time: string; channel: "in_app" | "email" };
  timezone: string;
}
export interface NotificationPreferencesResponse {
  preferences: NotificationPreferences;
  stored: boolean;
  digest_channels: Array<NotificationPreferences["digest"]["channel"]>;
}
export interface NotificationPreferencesUpdate {
  alerts?: Partial<Record<NotificationAlertKind, boolean>>;
  quiet_hours?: Partial<NotificationPreferences["quiet_hours"]>;
  digest?: Partial<NotificationPreferences["digest"]>;
  timezone?: string;
}
export async function getNotificationPreferences(spaceId: string, session: SessionCredentials): Promise<NotificationPreferencesResponse> {
  return apiFetch<NotificationPreferencesResponse>(`/v1/spaces/${spaceId}/notification-preferences`, { session });
}
export async function saveNotificationPreferences(
  spaceId: string,
  update: NotificationPreferencesUpdate,
  session: SessionCredentials
): Promise<NotificationPreferencesResponse> {
  return apiFetch<NotificationPreferencesResponse>(`/v1/spaces/${spaceId}/notification-preferences`, {
    method: "PUT", body: JSON.stringify(update), session,
  });
}

/** Whether a waiting approval is also emailed: the person's own channels for that kind of notice. On unless they chose otherwise. */
export async function getApprovalEmail(spaceId: string, session: SessionCredentials): Promise<boolean> {
  const { preferences } = await apiFetch<{ preferences: Array<{ kind: string; channels: string[] }> }>(`/v1/spaces/${spaceId}/notification-kinds`, { session });
  return preferences.find((item) => item.kind === "approval_requested")?.channels.includes("email") ?? true;
}
export async function saveApprovalEmail(spaceId: string, on: boolean, session: SessionCredentials): Promise<void> {
  await apiFetch(`/v1/spaces/${spaceId}/notification-kinds`, {
    method: "PUT", body: JSON.stringify({ kind: "approval_requested", channels: on ? ["in_app", "push", "email"] : ["in_app", "push"] }), session,
  });
}

// ── Context-window usage (§A1.27) ────────────────────────────────────────────

export interface ContextUsageBreakdown {
  key: string;
  label: string;
  tokens: number;
  estimated: boolean;
}

export interface ContextUsage {
  current_tokens: number;
  estimation_method?: string;
  /** False when the Spaces response could provide only a partial transcript page. */
  transcript_complete?: boolean;
  model: string;
  model_window: number;
  percent_full: number;
  /** Step 1: per-category breakdown for the Stats-tab segmented bar (conversation/overhead/free). */
  breakdown?: ContextUsageBreakdown[];
  daily_used: number | null;
  daily_limit: number | null;
  weekly_used: number | null;
  weekly_limit: number | null;
  monthly_used: number | null;
  monthly_limit: number | null;
}

export async function getContextUsage(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials,
  model?: string
): Promise<ContextUsage> {
  const qs = model ? `?model=${encodeURIComponent(model)}` : "";
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/context-usage${qs}`, { session });
}

/** Client-driven pre-send compaction — call when getContextUsage's percent_full crosses a
 *  threshold (the shell UI uses 85%, matching the compaction hook's own documented default). */
export async function compactSession(spaceId: string, sessionId: string, session: SessionCredentials): Promise<{ ok: boolean }> {
  return apiFetch(`/v1/spaces/${spaceId}/sessions/${sessionId}/compact`, { method: "POST", body: JSON.stringify({}), session });
}
