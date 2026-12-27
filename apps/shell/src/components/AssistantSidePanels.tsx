"use client";

// The rich assistant side panel — status/config, memory, crons, channels, sub-agents, files,
// skills, notifications — extracted from the now-removed /dashboard/chat page so the SAME panel
// works everywhere a conversation happens: the assistant/Home session (Chat.tsx with no
// threadId) AND a project thread (Chat.tsx with threadId+projectId), which previously only ever
// showed "Coming soon" for everything but Stats and the consult-subthread Assistant tab.
//
// A project thread scopes Config, Files and Routines to the selected project. Project routines wake
// the configured project planner. Space Assistant/Home exposes heartbeats separately. Channels,
// Memory, Skills and Notifications remain space-wide because their current APIs have no
// project-scoped model, and the skill library is shared within a Space. Local Machine is
// the one tab scoped the OTHER way — project-only, since local_grants.project_id already lets a
// grant be scoped to one project and the space-wide business detail page already owns the
// whole-space view.

import { WorkerSteerForm } from "./WorkerSteerForm";
import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { detectRuntimeAnomaly, isJobOverdue } from "@naelao/events";
import { presentAutonomyPolicy } from "@naelao/agent-sdk";
import { isWithinScheduledQuietHours } from "@naelao/types";
import { goalCancellationLabel, workerActivityLabel } from "../lib/worker-activity";
import { formatWorkerOutput, parseWorkerMergeResult, type WorkerMergeConflictView } from "../lib/worker-merge-result";
import { ChannelConnect, CHANNELS } from "./ChannelConnect";
import {
  getAssistantPolicy,
  updateAssistantPolicy,
  getAgentPolicy,
  updateAgentPolicy,
  getAssistantMemory,
  deleteAssistantMemory,
  editAssistantMemory,
  exportSkill,
  importSkill,
  listScheduledJobs,
  createScheduledJob,
  updateScheduledJob,
  toggleScheduledJob,
  decideScheduledJobChange,
  deleteScheduledJob,
  listScheduledJobRevisions,
  listScheduledJobRuns,
  reconcileScheduledJobRun,
  listAssistantChannels,
  assistantMailApi,
  listSubAgents,
  stopSubAgent,
  steerSubAgent,
  getSubAgentUsage,
  readWorkerWorkspaceConflictPreview,
  resolveWorkerWorkspaceConflict,
  listGoalActivity,
  listConversationGoalActivity,
  listAgentDefinitions,
  listAssistantFiles,
  listWorkspaceFiles,
  readAssistantFile,
  readWorkspaceFile,
  listArtifactsPage,
  getArtifact,
  deleteArtifact,
  getAssistantCapabilities,
  getSkillsDirectory,
  inheritSkills,
  listNotifications,
  markNotificationRead,
  listDurableTasks,
  stopProjectTask,
  type TaskStopReceipt,
  cancelRun,
  listLocalGrants,
  createLocalGrant,
  deleteLocalGrant,
  listMySpaces,
  getSpaceAnalytics,
  listSessions,
  type SessionCredentials,
  type AssistantPolicy,
  type AgentPolicy,
  type MemoryFact,
  type ScheduledJob,
  type ScheduledJobRun,
  type ChannelLink,
  type SubAgentSummary,
  type GoalActivity,
  type GoalWorkspaceLineage,
  type AgentDefinitionSummary,
  type WorkspaceFile,
  type ArtifactSummary,
  type ArtifactContent,
  type AssistantCapabilities,
  type AppNotification,
  type DurableAgentTask,
  type RunPendingApproval,
  type SpaceAnalytics,
  type SessionSummary,
  type LocalGrant,
  type DirectorySkill,
  type WorkspaceFileContent,
} from "@/lib/api";
import { revisionChanges, type RevisionChange } from "@/lib/schedule-revisions";
import { useProduct } from "@/lib/product-context";
import { canManageSpaceSettings } from "@/lib/roles";
import { FileViewer } from "@/components/FileViewer";
import { HtmlPreviewFrame } from "@/components/HtmlPreviewFrame";
import { ApprovedActionsEditor, type OperationGroup } from "./ApprovedActionsEditor";
import { InlineApprovalCard } from "./InlineApprovalCard";
import { InlineQuestionCard } from "./InlineQuestionCard";
import { InlineArtifactCard } from "./InlineArtifactCard";
import { CitationBadges } from "./CitationBadge";
import { botHref } from "../lib/bot-routes";

export type SidePanelTab =
  | "config"
  | "memory"
  | "crons"
  | "channels"
  | "heartbeats"
  | "sub-agents"
  | "tasks"
  | "files"
  | "artifacts"
  | "skills"
  | "notifications"
  | "local-machine";

const ALL_SIDE_PANEL_TABS: { key: SidePanelTab; label: string; assistantOnly?: boolean; projectOnly?: boolean }[] = [
  { key: "config", label: "Config" },
  { key: "memory", label: "Memory" },
  { key: "crons", label: "Routines", projectOnly: true },
  { key: "channels", label: "Channels" },
  // Heartbeats (the wake-up cadence: heartbeats/crons that did real work vs failed) is a
  // whole-business-oversight concept — meaningless scoped to a single project's own agent, which
  // doesn't run on its own heartbeat cycle the way the Space Assistant does. Assistant-view only.
  { key: "heartbeats", label: "Heartbeats", assistantOnly: true },
  { key: "sub-agents", label: "Workers" },
  { key: "tasks", label: "Tasks" },
  { key: "files", label: "Files" },
  // Phase 5: agent-authored deliverables, distinct from Files (the agent's own scratch
  // workspace) — replaces Chat.tsx's old hardcoded "Coming soon." placeholder tab. Space-wide
  // only for now (the backend has no per-project artifact scoping yet, matching Memory/Skills'
  // own precedent), so this renders identically whether opened from a project thread or Home.
  { key: "artifacts", label: "Artifacts" },
  { key: "skills", label: "Skills" },
  { key: "notifications", label: "Notifications" },
  // The business detail page (spaces/[businessId]) already has a full space-wide grants CRUD UI —
  // duplicating that here would be redundant. This tab is deliberately the OPPOSITE scoping: it
  // exists ONLY inside a project thread, showing the grants that would actually apply to a run in
  // THAT project (its own scoped grants plus every space-wide one, mirroring local-machine.ts's
  // own resolution rule) with the ability to add a grant scoped to just this project.
  { key: "local-machine", label: "Local Access" },
];

/** isProjectContext = true (a project thread) hides tabs that only make sense for the
 *  space-wide Space Assistant (currently just Heartbeats); false (Home/assistant session) hides
 *  the reverse — tabs that only make sense scoped to one project (currently just Local Machine). */
export function sidePanelTabs(isProjectContext: boolean): { key: SidePanelTab; label: string }[] {
  return ALL_SIDE_PANEL_TABS
    .filter((t) => !t.assistantOnly || !isProjectContext)
    .filter((t) => !t.projectOnly || isProjectContext)
    .map((t) => ({ key: t.key, label: t.label }));
}

/** @deprecated use sidePanelTabs(isProjectContext) — kept so any stale import doesn't hard-break. */
export const SIDE_PANEL_TABS = sidePanelTabs(false);

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatElapsedTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatTaskStartTime(value: string): string {
  // SQLite's datetime('now') values have no timezone suffix but represent UTC.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function taskOutcomePreview(task: DurableAgentTask): string {
  if (task.error) return task.error.slice(0, 400);
  if (typeof task.result === "string") return task.result.slice(0, 400);
  if (task.result && typeof task.result === "object") {
    const result = task.result as Record<string, unknown>;
    for (const key of ["final_answer", "summary", "message", "answer"]) {
      if (typeof result[key] === "string") return (result[key] as string).slice(0, 400);
    }
    try { return JSON.stringify(result).slice(0, 400); } catch { /* result stays opaque */ }
  }
  return "No result recorded yet.";
}

function taskProgressHint(status: DurableAgentTask["status"]): string | null {
  switch (status) {
    case "queued": return "Queued for background execution.";
    case "processing": return "Working in the background. Progress refreshes every five seconds.";
    case "awaiting_approval": return "Waiting for approval. The task resumes after you respond.";
    default: return null;
  }
}

function taskApprovalParams(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).slice(0, 24);
  if (!entries.length) return undefined;
  return Object.fromEntries(entries.map(([key, item]) => {
    let display: string;
    try {
      display = typeof item === "string" ? item : JSON.stringify(item) ?? String(item);
    } catch {
      display = String(item);
    }
    return [key.slice(0, 100), display.slice(0, 1000)];
  }));
}

function taskPendingItems(task: DurableAgentTask, key: "pending_approval" | "pending_question" | "deferred_approvals"): RunPendingApproval[] {
  if (!task.result || typeof task.result !== "object" || Array.isArray(task.result)) return [];
  const value = (task.result as Record<string, unknown>)[key];
  const candidates = Array.isArray(value) ? value : value ? [value] : [];
  return candidates.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const request = item as Record<string, unknown>;
    const id = typeof request.approval_id === "string" ? request.approval_id : typeof request.question_id === "string" ? request.question_id : "";
    if (!id || id.length > 160) return [];
    const params = taskApprovalParams(request.params);
    return [{
      approval_id: id,
      action_name: typeof request.action_name === "string" ? request.action_name.slice(0, 160) : key === "pending_question" ? "question" : "action",
      ...(params ? { params } : {}),
      ...(typeof request.expires_at === "number" ? { expires_at: request.expires_at } : {}),
      ...(key === "pending_question" ? { kind: "question" as const } : {}),
      ...(typeof request.question_id === "string" ? { question_id: request.question_id } : {}),
      ...(typeof request.question === "string" ? { question: request.question.slice(0, 2000) } : {}),
      ...(Array.isArray(request.options) ? { options: request.options.filter((option): option is string => typeof option === "string").slice(0, 20) } : {}),
      ...(Array.isArray(request.questions) ? { questions: request.questions.flatMap(entry => {
        if (!entry || typeof entry !== "object" || typeof (entry as { question?: unknown }).question !== "string") return [];
        const item = entry as { question: string; options?: unknown };
        const options = Array.isArray(item.options) ? item.options.filter((option): option is string => typeof option === "string").slice(0, 20).map(option => option.slice(0, 200)) : undefined;
        return [{ question: item.question.slice(0, 2000), ...(options?.length ? { options } : {}) }];
      }).slice(0, 5) } : {}),
    }];
  });
}

function taskCreatedArtifacts(task: DurableAgentTask): Array<{ artifact_id: string; filename: string; content_type?: string }> {
  if (!task.result || typeof task.result !== "object" || Array.isArray(task.result)) return [];
  const value = (task.result as Record<string, unknown>).created_artifacts;
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const artifact = item as Record<string, unknown>;
    if (typeof artifact.artifact_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(artifact.artifact_id)
        || typeof artifact.filename !== "string" || !artifact.filename.trim() || artifact.filename.length > 255) return [];
    return [{ artifact_id: artifact.artifact_id, filename: artifact.filename, ...(typeof artifact.content_type === "string" ? { content_type: artifact.content_type.slice(0, 160) } : {}) }];
  }).slice(0, 20);
}

function taskCitations(task: DurableAgentTask): Array<{ version: 1; ordinal: number; identity: string; document_id: string; chunk_id: string; label?: string;
  provenance?: { source_adapter?: string; source_revision?: number; source_content_sha256?: string;
    source_grant_revision?: number; chunk_content_sha256?: string } }> {
  if (!task.result || typeof task.result !== "object" || Array.isArray(task.result)) return [];
  const value = (task.result as Record<string, unknown>).citations;
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const citation = item as Record<string, unknown>;
    if (citation.version !== 1 || !Number.isSafeInteger(citation.ordinal) || typeof citation.document_id !== "string" || !citation.document_id
        || typeof citation.chunk_id !== "string" || !citation.chunk_id) return [];
    const documentId = citation.document_id.slice(0, 200), chunkId = citation.chunk_id.slice(0, 200);
    const rawProvenance = citation.provenance && typeof citation.provenance === "object" && !Array.isArray(citation.provenance)
      ? citation.provenance as Record<string, unknown> : {};
    const provenance = {
      ...(typeof rawProvenance.source_adapter === "string" && rawProvenance.source_adapter.length > 0 && rawProvenance.source_adapter.length <= 32
        ? { source_adapter: rawProvenance.source_adapter } : {}),
      ...(Number.isSafeInteger(rawProvenance.source_revision) && Number(rawProvenance.source_revision) > 0
        ? { source_revision: Number(rawProvenance.source_revision) } : {}),
      ...(typeof rawProvenance.source_content_sha256 === "string" && /^[a-f0-9]{64}$/.test(rawProvenance.source_content_sha256)
        ? { source_content_sha256: rawProvenance.source_content_sha256 } : {}),
      ...(Number.isSafeInteger(rawProvenance.source_grant_revision) && Number(rawProvenance.source_grant_revision) > 0
        ? { source_grant_revision: Number(rawProvenance.source_grant_revision) } : {}),
      ...(typeof rawProvenance.chunk_content_sha256 === "string" && /^[a-f0-9]{64}$/.test(rawProvenance.chunk_content_sha256)
        ? { chunk_content_sha256: rawProvenance.chunk_content_sha256 } : {}),
    };
    return [{ version: 1 as const, ordinal: citation.ordinal as number, identity: `${documentId}:${chunkId}`, document_id: documentId, chunk_id: chunkId,
      ...(typeof citation.label === "string" ? { label: citation.label.slice(0, 200) } : {}),
      ...(Object.keys(provenance).length ? { provenance } : {}) }];
  }).slice(0, 50);
}

function taskHostActions(task: DurableAgentTask): Array<{ sequence: number; tool_name: string; call_status: "succeeded" | "failed"; observed_at?: number; duration_ms?: number }> {
  if (!task.result || typeof task.result !== "object" || Array.isArray(task.result)) return [];
  const value = (task.result as Record<string, unknown>).host_actions;
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const action = item as Record<string, unknown>;
    if (!Number.isSafeInteger(action.sequence) || typeof action.tool_name !== "string"
        || (action.call_status !== "succeeded" && action.call_status !== "failed")) return [];
    const callStatus: "succeeded" | "failed" = action.call_status === "succeeded" ? "succeeded" : "failed";
    return [{ sequence: action.sequence as number, tool_name: action.tool_name.slice(0, 160), call_status: callStatus,
      ...(typeof action.observed_at === "number" && Number.isSafeInteger(action.observed_at) ? { observed_at: action.observed_at } : {}),
      ...(typeof action.duration_ms === "number" && Number.isFinite(action.duration_ms) && action.duration_ms >= 0 ? { duration_ms: action.duration_ms } : {}) }];
  }).slice(0, 40);
}

function StopDurableTaskButton({ spaceId, sessionId, taskId, session, onStopped }: { spaceId: string; sessionId: string; taskId: string; session: SessionCredentials; onStopped: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [requested, setRequested] = React.useState(false);
  const [message, setMessage] = React.useState("");
  async function stop() {
    setBusy(true);
    setMessage("");
    try {
      await cancelRun(spaceId, sessionId, taskId, session);
      setRequested(true);
      setMessage("Stop requested. The current operation may finish or be interrupted; completed external changes are not undone. Check the final task result before retrying.");
      onStopped();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not request stop.");
    } finally { setBusy(false); }
  }
  return <div style={{ marginTop: 6 }}>
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void stop()} disabled={busy || requested}>{busy ? "Requesting stop…" : requested ? "Stop requested" : "Stop task"}</button>
    <p style={{ color: "var(--text3)", fontSize: 11 }}>Stopping is cooperative. An in-flight operation may finish or be interrupted, and stopping does not undo external changes already committed.</p>
    {message && <p role="status" style={{ color: "var(--text3)", fontSize: 11 }}>{message}</p>}
  </div>;
}

function describeStopOutcome(outcome: string): string {
  if (outcome === "stopped") return "Stop requested. The task may finish or be interrupted; committed external effects are not undone.";
  if (outcome === "already_terminal") return "The task had already finished.";
  return "We couldn't confirm the stop. Check the result before retrying.";
}

function StopProjectTaskButton({ spaceId, projectId, taskId, session, onStopped }: { spaceId: string; projectId: string; taskId: string; session: SessionCredentials; onStopped: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [outcome, setOutcome] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  async function stop() {
    setBusy(true);
    setError("");
    try {
      const result = await stopProjectTask(spaceId, projectId, taskId, session);
      setOutcome(result.outcome);
      onStopped();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not stop the task.");
    } finally { setBusy(false); }
  }
  // Only a Project owner or Space owner/admin may stop; the server enforces it and a 403 is shown as text.
  return <div style={{ marginTop: 6 }}>
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void stop()} disabled={busy || (outcome !== null && outcome !== "uncertain")}>{busy ? "Stopping…" : "Stop task"}</button>
    <p style={{ color: "var(--text3)", fontSize: 11 }}>It may finish or be interrupted; committed external effects are not undone.</p>
    {outcome && <p role="status" style={{ color: "var(--text3)", fontSize: 11 }}>{describeStopOutcome(outcome)}</p>}
    {error && <p role="alert" style={{ color: "var(--danger, #dc2626)", fontSize: 11 }}>{error}</p>}
  </div>;
}

function StopReceiptLine({ receipt }: { receipt: TaskStopReceipt }) {
  const at = new Date(receipt.requested_at);
  return <p role="status" style={{ color: "var(--text3)", fontSize: 11 }}>
    Last stop request: {receipt.outcome.replaceAll("_", " ")}{Number.isNaN(at.getTime()) ? "" : ` · ${at.toLocaleString()}`}
  </p>;
}

function WorkerConflictResolutionEditor({ spaceId, session, sessionId, agentId, projectId, workerId, conflict, onResolved }: {
  spaceId: string; session: SessionCredentials; sessionId: string; agentId?: string | null | undefined; projectId: string; workerId: string;
  conflict: WorkerMergeConflictView;
  onResolved?: (() => void) | undefined;
}) {
  type ResolutionDraft = { content: string; deleted: boolean; initialized: boolean; copyFrom?: "target" | "worker" };
  type SubmittedResolution = { changes: Array<{ path: string; expectedTargetHash: string | null; expectedSourceHash: string | null; content: string | null; copyFrom?: "target" | "worker" }>; validationCommand: string };
  const [drafts, setDrafts] = React.useState<Record<string, ResolutionDraft>>({});
  const [validationCommand, setValidationCommand] = React.useState("");
  const [requestKey, setRequestKey] = React.useState<string | null>(null);
  const [submitted, setSubmitted] = React.useState<SubmittedResolution | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [preview, setPreview] = React.useState<Awaited<ReturnType<typeof readWorkerWorkspaceConflictPreview>>["preview"] | null>(null);
  const [previewError, setPreviewError] = React.useState("");
  const [pairPathInput, setPairPathInput] = React.useState("");
  const [manualPairedPath, setManualPairedPath] = React.useState("");
  const locked = submitted !== null;
  const pairedPath = conflict.otherPath ?? (manualPairedPath.trim() || undefined);
  const previewVersions = preview ? [
    { path: preview.path, target: preview.target, worker: preview.worker },
    ...(preview.paired ? [preview.paired] : []),
  ] : [];
  const conflictPaths = pairedPath ? [conflict.path, pairedPath] : [conflict.path];
  const previewReady = Boolean(preview && preview.path === conflict.path &&
    (!pairedPath || preview.paired?.path === pairedPath && Boolean(preview.paired.target.hash || preview.paired.worker.hash)) && !preview.stale &&
    previewVersions.length === conflictPaths.length &&
    previewVersions.every(item => [item.target, item.worker].every(version => version.hash === null || version.content !== null || version.copyAllowed === true)));
  const proposedChanges = previewReady ? previewVersions.map(item => {
    const draft = drafts[item.path] ?? { content: "", deleted: false, initialized: false };
    return { path: item.path, expectedTargetHash: item.target.hash, expectedSourceHash: item.worker.hash,
      content: draft.deleted || draft.copyFrom ? null : draft.content, ...(draft.copyFrom ? { copyFrom: draft.copyFrom } : {}) };
  }) : [];
  const selectedVersionCanCopy = (path: string, side: "target" | "worker") => {
    const item = previewVersions.find(candidate => candidate.path === path);
    return item?.[side].copyAllowed === true && item[side].hash !== null;
  };
  const readyToPublish = previewReady && proposedChanges.length === conflictPaths.length &&
    previewVersions.every(item => drafts[item.path]?.initialized || drafts[item.path]?.deleted) &&
    proposedChanges.every(change => !change.copyFrom || selectedVersionCanCopy(change.path, change.copyFrom)) &&
    (!pairedPath || proposedChanges.filter(change => change.content === null && change.copyFrom === undefined).length === 1);
  React.useEffect(() => {
    setPairPathInput(conflict.otherPath ?? "");
    setManualPairedPath("");
  }, [conflict.path, conflict.otherPath]);
  React.useEffect(() => {
    if (!sessionId || !projectId) return;
    let cancelled = false;
    setPreview(null);
    setPreviewError("");
    setDrafts({});
    setSubmitted(null);
    setRequestKey(null);
    setDone(false);
    setMessage("");
    setValidationCommand("");
    readWorkerWorkspaceConflictPreview(spaceId, workerId, session, { sessionId, ...(agentId ? { agentId } : {}), projectId, path: conflict.path,
      ...(pairedPath ? { pairedPath } : {}) })
      .then(result => { if (!cancelled) {
        setPreview(result.preview);
        setDrafts(Object.fromEntries([
          { path: result.preview.path }, ...(result.preview.paired ? [{ path: result.preview.paired.path }] : []),
        ].map(item => [item.path, { content: "", deleted: false, initialized: false }])));
        setPreviewError("");
      } })
      .catch(error => { if (!cancelled) setPreviewError(error instanceof Error ? error.message : "Could not load conflict versions."); });
    return () => { cancelled = true; };
  }, [spaceId, workerId, session, sessionId, agentId, projectId, conflict.path, pairedPath]);
  async function publish() {
    const nextKey = requestKey ?? crypto.randomUUID();
    const nextChanges = submitted ? submitted.changes : proposedChanges;
    const nextValidationCommand = submitted?.validationCommand ?? validationCommand.trim();
    setRequestKey(nextKey);
    setSubmitted({ changes: nextChanges, validationCommand: nextValidationCommand });
    setBusy(true);
    setMessage("");
    try {
      const primary = nextChanges.find(change => change.path === conflict.path);
      if (!primary) throw new Error("The primary conflict path is missing from this resolution.");
      const result = await resolveWorkerWorkspaceConflict(spaceId, workerId, session, {
        sessionId, ...(agentId ? { agentId } : {}), projectId, path: conflict.path,
        expectedTargetHash: primary.expectedTargetHash, expectedSourceHash: primary.expectedSourceHash,
        content: primary.content, ...(primary.copyFrom ? { copyFrom: primary.copyFrom } : {}), ...(nextChanges.length > 1 ? { changes: nextChanges } : {}),
        idempotencyKey: nextKey, validationCommand: nextValidationCommand,
      });
      setDone(true);
      setMessage(`The ${nextChanges.length}-path resolution passed on review revision ${result.resolution.validation.revision} and was published atomically through the checked workspace coordinator. The original worker branch is retained.`);
      onResolved?.();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The resolution could not be published.");
      onResolved?.();
    } finally { setBusy(false); }
  }
  return <div style={{ marginTop: 8, borderTop: "1px solid var(--border, #64748b44)", paddingTop: 7 }}>
    {!projectId ? <p style={{ margin: 0, fontSize: 11, color: "var(--text3)" }}>Open this worker in its bot thread with bot write access to resolve a file.</p> : <>
      <details style={{ marginBottom: 7 }}>
        <summary style={{ cursor: "pointer", fontSize: 11 }}>Compare current target and worker versions{conflict.otherPath ? " for both paths" : ""}</summary>
        {previewError && <p role="status" style={{ fontSize: 11, color: "var(--text3)" }}>{previewError}</p>}
        {preview && !previewReady && <p role="alert" style={{ fontSize: 11, color: "var(--danger, #dc2626)" }}>The current path set or branch versions no longer match this conflict record. Publishing is disabled until a fresh conflict review is recorded.</p>}
        {!preview && !previewError && <p role="status" style={{ fontSize: 11, color: "var(--text3)" }}>Loading current branch versions before resolution is enabled.</p>}
        {preview && !preview.stale && !previewReady && <p role="status" style={{ fontSize: 11, color: "var(--text3)" }}>At least one existing version is oversized, unavailable, or failed its integrity check; this editor cannot safely resolve it.</p>}
        {preview && <div style={{ display: "grid", gap: 8, marginTop: 5 }}>
          {previewVersions.map(item => <section key={item.path} aria-label={`Conflict versions for ${item.path}`} style={{ border: "1px solid var(--border, #64748b44)", borderRadius: 6, padding: 6 }}>
            <strong style={{ fontSize: 11 }}>{item.path}</strong>
            <div style={{ display: "grid", gap: 6, marginTop: 5 }}>
              {(["target", "worker"] as const).map(side => {
                const version = item[side];
                return <div key={side} style={{ border: "1px solid var(--border, #64748b44)", borderRadius: 6, padding: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 10 }}><strong>{side === "target" ? "Current target" : "Retained worker"}</strong><code>{version.hash ?? "file absent"}</code></div>
                  {version.content !== null ? <>
                    <pre style={{ margin: "5px 0", maxHeight: 150, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", font: "10px/1.4 var(--font-mono, monospace)" }}>{version.content}</pre>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy || locked || done} onClick={() => setDrafts(current => ({ ...current, [item.path]: { content: version.content ?? "", deleted: false, initialized: true } }))}>Use {side} text as starting point for {item.path}</button>
                  </> : <>
                    <p style={{ margin: "5px 0 0", fontSize: 10, color: "var(--text3)" }}>{version.unavailableReason ?? "No text content is available."}{version.copyAllowed ? " A bounded exact copy can be verified server-side; bytes are never sent to this editor." : ""}</p>
                    {version.copyAllowed && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || locked || done || version.hash === null} onClick={() => setDrafts(current => ({ ...current, [item.path]: { content: "", deleted: false, initialized: true, copyFrom: side } }))}>Keep exact {side} bytes for {item.path}</button>}
                  </>}
                </div>;
              })}
            </div>
          </section>)}
        </div>}
      </details>
      {previewVersions.map(item => {
        const draft = drafts[item.path] ?? { content: "", deleted: false, initialized: false };
        const saved = submitted?.changes.find(change => change.path === item.path);
        const deleted = saved ? saved.content === null && saved.copyFrom === undefined : draft.deleted;
          const value = saved ? saved.content ?? "" : draft.content;
        return <div key={item.path} style={{ marginTop: 6 }}>
          <strong style={{ display: "block", fontSize: 11 }}>{item.path} resolution</strong>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, marginTop: 4 }}>
            <input type="checkbox" checked={deleted} disabled={busy || locked || done} onChange={event => setDrafts(current => ({ ...current, [item.path]: { content: draft.content, deleted: event.target.checked, initialized: true } }))} />
            Delete this path in the target workspace
          </label>
          {!deleted && draft.copyFrom && <p role="status" style={{ margin: "5px 0 0", fontSize: 10, color: "var(--text3)" }}>The server verifies the selected {draft.copyFrom} bytes by SHA-256 before keeping them; file contents remain server-side.</p>}
          {!deleted && !draft.copyFrom && <>
            <label style={{ display: "block", fontSize: 11, fontWeight: 600, marginTop: 5 }} htmlFor={`worker-resolution-${workerId}-${encodeURIComponent(item.path)}`}>Reviewer-authored file contents</label>
            <textarea id={`worker-resolution-${workerId}-${encodeURIComponent(item.path)}`} value={value}
              onChange={event => setDrafts(current => ({ ...current, [item.path]: { content: event.target.value, deleted: false, initialized: true } }))} disabled={busy || locked || done} rows={6} maxLength={65_536}
              aria-label={`Resolution content for ${item.path}`} style={{ width: "100%", marginTop: 4, resize: "vertical", font: "11px/1.45 var(--font-mono, monospace)" }} />
          </>}
        </div>;
      })}
      <label style={{ display: "block", fontSize: 11, fontWeight: 600, marginTop: 6 }} htmlFor={`worker-validation-${workerId}-${encodeURIComponent(conflict.path)}`}>Package test command</label>
      <input id={`worker-validation-${workerId}-${encodeURIComponent(conflict.path)}`} value={locked ? submitted.validationCommand : validationCommand}
        onChange={event => setValidationCommand(event.target.value)} disabled={busy || locked || done} maxLength={256} placeholder="pnpm test"
        aria-label={`Package test command for ${conflict.path}`} style={{ width: "100%", marginTop: 4 }} />
      <p style={{ margin: "3px 0", fontSize: 10, color: "var(--text3)" }}>The supported package test command runs against an isolated copy of this reviewed revision before publication. Current execution authorization and configured bot and tenant quota gates apply; this receipt does not show per-run infrastructure cost.</p>
      {!conflict.otherPath && conflict.reason === "delete_edit_or_path_collision" && <div style={{ margin: "6px 0", fontSize: 11 }}>
        <label htmlFor={`worker-related-path-${workerId}-${encodeURIComponent(conflict.path)}`}>Possible related path (optional, for a rename/edit review)</label>
        <div style={{ display: "flex", gap: 6, marginTop: 3 }}>
          <input id={`worker-related-path-${workerId}-${encodeURIComponent(conflict.path)}`} value={pairPathInput} maxLength={512}
            disabled={busy || locked || done} onChange={event => setPairPathInput(event.target.value)} placeholder="src/new-name.ts" style={{ flex: 1 }} />
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || locked || done || !pairPathInput.trim() || pairPathInput.trim() === conflict.path}
            onClick={() => setManualPairedPath(pairPathInput.trim())}>Review both paths</button>
          {manualPairedPath && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || locked || done}
            onClick={() => { setManualPairedPath(""); setPairPathInput(""); }}>Clear pair</button>}
        </div>
        {manualPairedPath && <p role="status" style={{ margin: "3px 0", color: "var(--text3)" }}>This second path was selected by you; the report does not prove a rename. Inspect both current branch versions before publishing the checked change set.</p>}
      </div>}
      {pairedPath && <p style={{ margin: "3px 0", fontSize: 10, color: "var(--text3)" }}>{conflict.reason === "rename_edit_candidate"
        ? <>The other path is a possible rename target, matched by exact base-file bytes. Review both paths; to keep the rename, carry the desired edit into the new path and delete the obsolete path in this same checked change set. The retained worker branch is unchanged.</>
        : conflict.otherPath ? <>This pair has colliding path names. Delete one of the two paths in the reviewed change set to remove the collision before publication.</>
          : <>Review both selected branch paths. Publishing requires deleting one path in the same checked change set. The retained worker branch is unchanged.</>}</p>}
      {previewReady && <details style={{ marginTop: 6 }}>
        <summary style={{ cursor: "pointer", fontSize: 11 }}>Review target-to-resolution diff</summary>
        {previewVersions.map(item => {
          const change = submitted?.changes.find(candidate => candidate.path === item.path) ?? proposedChanges.find(candidate => candidate.path === item.path);
          return <div key={item.path} style={{ marginTop: 7 }}>
            <strong style={{ fontSize: 10 }}>{item.path}</strong>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 6, marginTop: 3 }}>
              <div><strong style={{ fontSize: 10 }}>Current target</strong><pre aria-label={`Current target before resolution for ${item.path}`} style={{ margin: "4px 0 0", padding: 6, maxHeight: 180, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", borderRadius: 5, background: "var(--surface2)", font: "10px/1.4 var(--font-mono, monospace)" }}>{item.target.content ?? (item.target.hash ? `[binary or unavailable bytes · sha256 ${item.target.hash}]` : "[file absent]")}</pre></div>
              <div><strong style={{ fontSize: 10 }}>Proposed resolution</strong><pre aria-label={`Proposed resolution after review for ${item.path}`} style={{ margin: "4px 0 0", padding: 6, maxHeight: 180, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", borderRadius: 5, background: "var(--surface2)", font: "10px/1.4 var(--font-mono, monospace)" }}>{change?.copyFrom ? `[exact ${change.copyFrom} bytes copied · sha256 ${change.copyFrom === "target" ? change.expectedTargetHash : change.expectedSourceHash}]` : change?.content ?? "[file deleted]"}</pre></div>
            </div>
          </div>;
        })}
      </details>}
      {!done && <div style={{ display: "flex", gap: 6, marginTop: 5 }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !sessionId || !previewReady || !locked && (!readyToPublish || !validationCommand.trim())}
          onClick={() => void publish()}>{busy ? "Running test and publishing…" : locked ? "Retry same test and resolution" : "Run test and publish"}</button>
        {locked && !busy && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRequestKey(null); setSubmitted(null); setMessage(""); }}>Edit resolution</button>}
      </div>}
      {message && <p role={done ? "status" : "alert"} style={{ margin: "5px 0 0", fontSize: 11, color: done ? "var(--accent)" : "var(--danger, #dc2626)" }}>{message}</p>}
      <p style={{ margin: "5px 0 0", fontSize: 10, color: "var(--text3)" }}>Publishing updates the bot workspace after a current-head and expected-hash check. This action is unavailable while workspace rollout is disabled.</p>
    </>}
  </div>;
}

function WorkerResultView({ result, maxOutput = 8_000, resolution }: { result: string; maxOutput?: number; resolution?: {
  spaceId: string; session: SessionCredentials; sessionId?: string | null | undefined; agentId?: string | null | undefined; projectId?: string | null | undefined; workerId: string; onResolved?: (() => void) | undefined;
} }) {
  const mergeResult = parseWorkerMergeResult(result);
  if (!mergeResult) {
    return <pre style={{ margin: "6px 0 0", padding: 8, maxHeight: 180, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", borderRadius: 7, background: "var(--surface2)", color: "var(--text2)", font: "11px/1.45 var(--font-mono, monospace)" }}>{result.slice(0, maxOutput)}{result.length > maxOutput ? "…" : ""}</pre>;
  }
  const workerOutput = formatWorkerOutput(mergeResult.workerOutput);
  const resolved = new Map(mergeResult.workspaceMerge.manualResolutions.map(item => [item.path, item]));
  const validationByPath = new Map(mergeResult.workspaceMerge.validationReceipts.map(item => [item.path, item]));
  const passedValidationCount = mergeResult.workspaceMerge.manualResolutions.filter(item => item.validation?.status === "passed").length +
    mergeResult.workspaceMerge.validationReceipts.filter(item => item.publicationStatus !== undefined && item.status === "passed").length;
  return <section aria-label="Worker workspace merge review" style={{ marginTop: 8, padding: 9, border: "1px solid var(--border, #64748b44)", borderRadius: 7 }}>
    <p role="status" style={{ margin: 0, fontWeight: 600 }}>{mergeResult.workspaceMerge.status === "integrated"
      ? "Worker changes passed the bot-owned check on the pinned integration candidate and were published. The original worker branch is retained."
      : mergeResult.workspaceMerge.status === "manually_resolved"
      ? "All reported file conflicts have a checked manual resolution. The original worker branch is retained."
      : mergeResult.workspaceMerge.status === "partially_resolved"
        ? "Some file conflicts have checked manual resolutions; remaining worker changes are still unapplied."
        : "Worker changes were not integrated. Both worker and target branches remain available for review."}</p>
    <p style={{ margin: "4px 0", color: "var(--text3)", fontSize: 11 }}>
      Integrated test receipts: {passedValidationCount} passed{mergeResult.workspaceMerge.validationReceipts.length > 0
        ? ` · ${mergeResult.workspaceMerge.validationReceipts.filter(item => item.status !== "passed").length} failed, blocked, or uncertain`
        : passedValidationCount === 0 ? " · none recorded" : ""}.
    </p>
    {mergeResult.workspaceMerge.validationReceipts.filter(item => item.publicationStatus).map((receipt, index) => <p key={`${receipt.executionId}:${index}`} style={{ margin: "4px 0", color: "var(--text3)", fontSize: 10, overflowWrap: "anywhere" }}>
      Project check {receipt.status} on {receipt.branch} revision {receipt.revision} ({receipt.manifestHash.slice(0, 12)}…) against target revision {receipt.targetRevision} ({receipt.targetManifestHash.slice(0, 12)}…); publication {receipt.publicationStatus?.replaceAll("_", " ")}.
      {receipt.reason ? ` ${receipt.reason.replaceAll("_", " ")}.` : ""}
    </p>)}
    {mergeResult.modifiedFiles.length > 0 && <div style={{ margin: "4px 0", fontSize: 11 }}>
      <strong>Worker-reported changed paths</strong>
      <ul style={{ margin: "3px 0", paddingLeft: 20 }}>{mergeResult.modifiedFiles.map(path => <li key={path}><code>{path}</code></li>)}</ul>
    </div>}
    <p style={{ margin: "4px 0", color: "var(--text3)", fontSize: 11 }}>Review these paths before choosing a resolution.</p>
    <ul style={{ margin: "6px 0", paddingLeft: 20 }}>
      {mergeResult.workspaceMerge.conflicts.map((conflict, index) => <li key={`${conflict.path}:${conflict.otherPath ?? ""}:${index}`} style={{ marginBottom: 8, overflowWrap: "anywhere" }}>
        <div><code>{conflict.path}</code>{conflict.otherPath && <> conflicts with <code>{conflict.otherPath}</code></>} <span>· {conflict.reason.replaceAll("_", " ")}</span></div>
        <details style={{ marginTop: 3 }}><summary style={{ cursor: "pointer" }}>Input hashes</summary>
          <dl style={{ display: "grid", gridTemplateColumns: "50px minmax(0, 1fr)", gap: "2px 6px", margin: "4px 0", fontSize: 10 }}>
            <dt>Base</dt><dd style={{ margin: 0, overflowWrap: "anywhere" }}><code>{conflict.baseHash ?? "not present"}</code></dd>
            <dt>Target</dt><dd style={{ margin: 0, overflowWrap: "anywhere" }}><code>{conflict.targetHash ?? "not present"}</code></dd>
            <dt>Worker</dt><dd style={{ margin: 0, overflowWrap: "anywhere" }}><code>{conflict.sourceHash ?? "not present"}</code></dd>
          </dl>
        </details>
        {resolved.has(conflict.path) ? <p role="status" style={{ margin: "5px 0 0", fontSize: 11, color: "var(--accent)" }}>
          Reviewed resolution for {resolved.get(conflict.path)!.paths.join(", ")} at revision {resolved.get(conflict.path)!.revision} on {resolved.get(conflict.path)!.reviewBranch} ({resolved.get(conflict.path)!.status}); deleted {resolved.get(conflict.path)!.deletedPaths.length ? resolved.get(conflict.path)!.deletedPaths.join(", ") : "no paths"}.
          {resolved.get(conflict.path)!.copiedVersions.length > 0 && <> Kept exact bytes: {resolved.get(conflict.path)!.copiedVersions.map(item => `${item.path} from ${item.from} (${item.hash.slice(0, 12)}…)`).join(", ")}.</>}
          {resolved.get(conflict.path)!.validation && <> Tests passed on review revision {resolved.get(conflict.path)!.validation!.revision} ({resolved.get(conflict.path)!.validation!.manifestHash.slice(0, 12)}…) against target revision {resolved.get(conflict.path)!.validation!.targetRevision} ({resolved.get(conflict.path)!.validation!.targetManifestHash.slice(0, 12)}…).</>}
        </p> : validationByPath.has(conflict.path) ? <p role="status" style={{ margin: "5px 0 0", fontSize: 11, color: validationByPath.get(conflict.path)!.status === "passed" ? "var(--accent)" : "var(--danger, #dc2626)" }}>
          Validation {validationByPath.get(conflict.path)!.status} on review revision {validationByPath.get(conflict.path)!.revision} ({validationByPath.get(conflict.path)!.manifestHash.slice(0, 12)}…) against target revision {validationByPath.get(conflict.path)!.targetRevision} ({validationByPath.get(conflict.path)!.targetManifestHash.slice(0, 12)}…). {validationByPath.get(conflict.path)!.reason?.replaceAll("_", " ") ?? "The resolution was not published."}
        </p> : resolution?.sessionId && resolution.projectId ? <WorkerConflictResolutionEditor spaceId={resolution.spaceId} session={resolution.session}
            sessionId={resolution.sessionId ?? ""} agentId={resolution.agentId} projectId={resolution.projectId ?? ""}
            workerId={resolution.workerId} conflict={conflict} onResolved={resolution.onResolved} /> : null}
      </li>)}
    </ul>
    {mergeResult.workspaceMerge.omitted > 0 && <p style={{ margin: "4px 0", color: "var(--text3)", fontSize: 11 }}>{mergeResult.workspaceMerge.omitted} additional conflicts omitted.</p>}
    {workerOutput && <details><summary style={{ cursor: "pointer" }}>Worker result</summary><pre style={{ margin: "5px 0 0", maxHeight: 180, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word", font: "11px/1.45 var(--font-mono, monospace)" }}>{workerOutput.slice(0, maxOutput)}{workerOutput.length > maxOutput ? "…" : ""}</pre></details>}
  </section>;
}

function GoalWorkspaceLineageView({ lineage }: { lineage: GoalWorkspaceLineage }) {
  return <div data-technical-detail="identifiers" style={{ color: "var(--text3)", fontSize: 10, marginTop: 4, overflowWrap: "anywhere" }}>
    <div>Workspace branch: <code>{lineage.branch}</code> · attempt {lineage.attempt}</div>
    {lineage.base && <div>Branch base: <code>{lineage.base.parentBranch}</code> revision {lineage.base.revision} · manifest <code>{lineage.base.manifestHash}</code></div>}
    {lineage.lastCheckpoint
      ? <div>Last recorded worker checkpoint{lineage.lastCheckpoint.attempt ? ` · attempt ${lineage.lastCheckpoint.attempt}` : ""}: revision {lineage.lastCheckpoint.revision} · manifest <code>{lineage.lastCheckpoint.manifestHash}</code>{lineage.lastCheckpoint.savedAt ? ` · ${new Date(lineage.lastCheckpoint.savedAt).toLocaleString()}` : ""}. Task activity does not recheck whether this saved pin is current.</div>
      : <div>Worker checkpoint revision unavailable.</div>}
    {lineage.validationReceipts.map((receipt, index) => <div key={`${receipt.completedAt}:${receipt.commandHash}:${index}`}>
      Checked integration: validation {receipt.status} on <code>{receipt.branch}</code> revision {receipt.revision} ({receipt.manifestHash}); source <code>{receipt.sourceBranch}</code>@{receipt.sourceCommitId ?? "unavailable"} → candidate <code>{receipt.candidateBranch}</code>@{receipt.candidateCommitId ?? "unavailable"} → target <code>{receipt.targetBranch}</code> revision {receipt.targetRevision} ({receipt.targetManifestHash}) @{receipt.targetCommitId ?? "unavailable"}; publication {receipt.publicationStatus.replaceAll("_", " ")}.
    </div>)}
    {lineage.publicationAttempts.map((attempt, index) => <div key={`${attempt.updatedAt}:${attempt.attempt}:${index}`}>
      Publication attempt {attempt.attempt}: {attempt.status.replaceAll("_", " ")} for <code>{attempt.targetBranch}</code> revision {attempt.targetRevision}.
    </div>)}
  </div>;
}

function goalDecisionHoldMessage(reason: string): string {
  switch (reason.split(":", 1)[0]) {
    case "decision_revision_changed": return "The referenced decision changed after this task was planned.";
    case "decision_not_active": return "The referenced Bot decision is no longer active.";
    case "decision_unavailable": return "A referenced Bot decision is missing from the current register.";
    case "workspace_revision_stale": return "The Bot workspace has moved past this decision’s pinned revision.";
    case "workspace_revision_unavailable": return "The current Bot workspace revision could not be verified.";
    case "decision_project_scope_unavailable": return "The task’s Bot scope could not be verified.";
    case "decision_journal_unavailable":
    case "decision_validation_unavailable": return "The current Bot decision register could not be verified.";
    default: return "A Bot decision reference could not be verified.";
  }
}

function GoalDecisionHoldNotice({ reason, decisionRefs, projectId, productSlug }: {
  reason: string;
  decisionRefs?: Array<{ id: string; revision: number }> | undefined;
  projectId?: string | null | undefined;
  productSlug: string;
}) {
  return <div role="status" style={{ color: "var(--danger, #dc2626)", fontSize: 11, marginTop: 3 }}>
    <div><strong>Task held for Bot decision review.</strong> {goalDecisionHoldMessage(reason)}</div>
    {decisionRefs?.length ? <div>Referenced decisions: {decisionRefs.map(ref => `${ref.id.slice(0, 48)} · revision ${ref.revision}`).join("; ")}</div> : null}
    {projectId
      ? <div><Link href={`${botHref(productSlug, projectId)}#project-decision-review-heading`} style={{ color: "var(--accent)" }}>Open the bot decision register</Link>. Review does not change or resume this task.</div>
      : <div>Open this task from its authorized Bot conversation to inspect the current decision.</div>}
  </div>;
}

function TasksPanel({ spaceId, session, sessionId, agentId, lastRunId, projectId }: { spaceId: string; session: SessionCredentials; sessionId?: string | null | undefined; agentId?: string | null | undefined; lastRunId?: string | null | undefined; projectId?: string | null | undefined }) {
  const product = useProduct();
  const [tasks, setTasks] = React.useState<DurableAgentTask[]>([]);
  const [workers, setWorkers] = React.useState<SubAgentSummary[]>([]);
  const [goals, setGoals] = React.useState<GoalActivity[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadedOlder, setLoadedOlder] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [workerError, setWorkerError] = React.useState(false);
  const [goalError, setGoalError] = React.useState(false);
  const scopeKey = JSON.stringify([spaceId, sessionId ?? null, projectId ?? null]);
  const taskScopeRef = React.useRef(scopeKey);
  React.useEffect(() => {
    taskScopeRef.current = scopeKey;
    setTasks([]);
    setNextCursor(null);
    setLoadedOlder(false);
  }, [scopeKey]);
  const refresh = React.useCallback(async () => {
    if (!sessionId && !projectId) { setTasks([]); setWorkers([]); setGoals([]); setLoading(false); setError("Open a conversation or bot to see its durable tasks."); setWorkerError(false); setGoalError(false); return; }
    const scoped = { sessionId, ...(agentId ? { agentId } : {}) };
    const [taskResult, workerResult, historyGoalResult, latestGoalResult] = await Promise.allSettled([
      listDurableTasks(spaceId, session, { ...(sessionId ? { sessionId } : {}), ...(projectId ? { projectId } : {}) }),
      sessionId ? listSubAgents(spaceId, session, "", scoped) : Promise.resolve([] as SubAgentSummary[]),
      sessionId ? listConversationGoalActivity(spaceId, session, scoped as { sessionId: string; agentId?: string | null | undefined }) : Promise.resolve([] as GoalActivity[]),
      sessionId && lastRunId ? listGoalActivity(spaceId, session, lastRunId, scoped) : Promise.resolve([] as GoalActivity[]),
    ]);
    if (taskScopeRef.current !== scopeKey) return;
    if (taskResult.status === "fulfilled") {
      setTasks(current => {
        const merged = new Map(current.filter(task => Date.parse(task.expires_at) > Date.now()).map(task => [task.task_id, task]));
        for (const task of taskResult.value.tasks) merged.set(task.task_id, task);
        return [...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.task_id.localeCompare(a.task_id));
      });
      if (!loadedOlder) setNextCursor(taskResult.value.next_cursor);
      setError(null);
    }
    else setError(taskResult.reason instanceof Error ? taskResult.reason.message : "Task status is unavailable.");
    if (workerResult.status === "fulfilled") { setWorkers(workerResult.value); setWorkerError(false); }
    else setWorkerError(true);
    const historyGoals = historyGoalResult.status === "fulfilled" ? historyGoalResult.value : [];
    const latestGoals = latestGoalResult.status === "fulfilled" ? latestGoalResult.value : [];
    const combinedGoals = [...historyGoals, ...latestGoals.filter(goal => !historyGoals.some(item => item.id === goal.id))];
    setGoals(combinedGoals);
    setGoalError(historyGoalResult.status === "rejected" && latestGoalResult.status === "rejected");
    setLoading(false);
  }, [spaceId, sessionId, agentId, lastRunId, projectId, scopeKey, loadedOlder, session.sessionToken, session.endUserId]);
  const loadMore = React.useCallback(async () => {
    if (!nextCursor || loadingMore || (!sessionId && !projectId)) return;
    const requestedScope = scopeKey;
    setLoadingMore(true);
    try {
      const page = await listDurableTasks(spaceId, session, { ...(sessionId ? { sessionId } : {}), ...(projectId ? { projectId } : {}) }, nextCursor);
      if (taskScopeRef.current !== requestedScope) return;
      setTasks(current => {
        const merged = new Map(current.map(task => [task.task_id, task]));
        for (const task of page.tasks) merged.set(task.task_id, task);
        return [...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.task_id.localeCompare(a.task_id));
      });
      setNextCursor(page.next_cursor);
      setLoadedOlder(true);
    } catch (cause) {
      if (taskScopeRef.current === requestedScope) setError(cause instanceof Error ? cause.message : "More task history is unavailable.");
    } finally {
      if (taskScopeRef.current === requestedScope) setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, sessionId, projectId, scopeKey, spaceId, session.sessionToken, session.endUserId]);
  React.useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (!active) return;
      await refresh();
      if (active) timer = setTimeout(tick, 5000);
    };
    void tick();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [refresh]);
  return <section aria-label="Durable tasks">
    <div className="tp-section">{projectId && !sessionId ? "Bot activity" : "Conversation tasks"}</div>
    <p className="workspace-tab-empty">{projectId && !sessionId ? "Most recent background tasks in this bot. Bot owners and Space admins can stop a running task here; open a task’s conversation to review it or answer approvals if you have access there." : "Background work remains available after leaving this page. Status refreshes every five seconds."}</p>
    {loading && <p className="workspace-tab-empty">Loading task history…</p>}
    {error && <p role="status" className="workspace-tab-empty">{error}</p>}
    {!loading && !error && tasks.length === 0 && <p className="workspace-tab-empty">No durable tasks for this {projectId && !sessionId ? "project" : "conversation"} yet.</p>}
    {tasks.map(task => <article className="settings-block" style={{ padding: 12, marginTop: 8 }} key={task.task_id}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong>{task.status === "awaiting_approval" ? "Waiting for approval" : task.status.replaceAll("_", " ")}</strong>
        <code style={{ fontSize: 10 }}>{task.task_id.slice(0, 12)}</code>
      </div>
      {projectId && !sessionId && <p style={{ color: "var(--text3)", fontSize: 11 }}>Conversation: <Link href={`/p/${product.slug}/sessions/${encodeURIComponent(task.session_id)}`}>{task.session_id.slice(0, 24)}</Link></p>}
      <p style={{ color: "var(--text3)", fontSize: 11 }}>Started {formatTaskStartTime(task.created_at)}{typeof task.elapsed_ms === "number" && Number.isFinite(task.elapsed_ms) && task.elapsed_ms >= 0 ? ` · Elapsed ${formatElapsedTime(task.elapsed_ms)} (includes approval waits)` : ""}</p>
      {task.recovery?.state === "checkpoint_available" && task.recovery.checkpoint && <p role="status" style={{ color: task.recovery.checkpoint.stale ? "var(--text3)" : "var(--accent)", fontSize: 11 }}>
        Last durable step: {task.recovery.checkpoint.step_name} · checkpoint {task.recovery.checkpoint.sequence} · {new Date(task.recovery.checkpoint.recorded_at).toLocaleString()}
        {task.recovery.checkpoint.stale ? " · workflow advanced after this checkpoint; later work may be unsaved" : ""}. Unsaved process memory cannot be recovered.
      </p>}
      {task.recovery && task.recovery.state !== "checkpoint_available" && <p role="status" style={{ color: "var(--text3)", fontSize: 11 }}>
        {task.recovery.state === "no_durable_checkpoint" ? "No durable step checkpoint is available." : task.recovery.state === "journal_unavailable" ? "Durable recovery status is unavailable." : "Durable recovery scope could not be verified."} Unsaved process memory cannot be recovered.
      </p>}
      {!task.error && <p style={{ overflowWrap: "anywhere" }}>{taskProgressHint(task.status) ?? taskOutcomePreview(task)}</p>}
      {task.error && <p role="alert" style={{ color: "var(--danger, #dc2626)", overflowWrap: "anywhere" }}>{task.error.slice(0, 400)}</p>}
      {task.coordination_summary && <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: "var(--text2)" }}>Worker coordination · {task.coordination_summary.graph_count} graphs · {task.coordination_summary.task_count} steps</summary>
        <p style={{ color: "var(--text3)", fontSize: 11 }}>Aggregate status only. Worker instructions, results and messages remain in the task conversation.</p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11 }}>
          {Object.entries(task.coordination_summary.statuses).map(([status, count]) => count > 0 && <span key={status}>{status.replaceAll("_", " ")}: {count}</span>)}
          {task.coordination_summary.escalation_count > 0 && <span>Escalations: {task.coordination_summary.escalation_count}</span>}
          {task.coordination_summary.fixer_count > 0 && <span>Fixers: {task.coordination_summary.fixer_count}</span>}
          {(task.coordination_summary.shadow_review_count ?? 0) > 0 && <span>Advisory findings: {task.coordination_summary.shadow_review_count}</span>}
          {(task.coordination_summary.shadow_uncertain_count ?? 0) > 0 && <span>Advisory uncertain: {task.coordination_summary.shadow_uncertain_count}</span>}
          {(task.coordination_summary.verification_passed_count ?? 0) > 0 && <span>Verified: {task.coordination_summary.verification_passed_count}</span>}
          {(task.coordination_summary.verification_failed_count ?? 0) > 0 && <span>Verification failed: {task.coordination_summary.verification_failed_count}</span>}
          {(task.coordination_summary.verification_review_count ?? 0) > 0 && <span>Needs review: {task.coordination_summary.verification_review_count}</span>}
          {(task.coordination_summary.dispatch_blocked_count ?? 0) > 0 && <span>Dispatch blocked: {task.coordination_summary.dispatch_blocked_count}</span>}
          {task.coordination_summary.decision_budget && <span>Decision budget: {task.coordination_summary.decision_budget.reserved_credits} reserved credits · {task.coordination_summary.decision_budget.settled_credits} settled credits · {task.coordination_summary.decision_budget.uncertain_calls} uncertain</span>}
        </div>
        {(task.coordination_summary.runtime_workers ?? []).map((worker, index) => <div key={`${worker.graph_id ?? index}:${worker.task_id}`} style={{ display: "flex", flexWrap: "wrap", gap: 7, paddingTop: 5, fontSize: 11, color: "var(--text3)" }}>
          <code>{worker.graph_id ? `${worker.graph_id} · ` : ""}{worker.task_id.slice(0, 20)}</code><span>{worker.capability ?? "worker runtime"}</span><span>{worker.status.replaceAll("_", " ")}</span><span>Verification: {(worker.verification_status ?? "not_required").replaceAll("_", " ")}</span>
          {worker.status === "waiting" && worker.queue_position !== undefined && <span>Queue position {worker.queue_position}</span>}
          {worker.queue_wait_ms !== undefined && <span>Waited {formatElapsedTime(worker.queue_wait_ms)}</span>}
          {worker.started_at_ms !== undefined && <span>Started {new Date(worker.started_at_ms).toLocaleTimeString()}</span>}
          {worker.execution_ms !== undefined && <span>Runtime {formatElapsedTime(worker.execution_ms)}</span>}
        </div>)}
      </details>}
      {projectId && !sessionId && task.status !== "complete" && task.status !== "failed" && <StopProjectTaskButton spaceId={spaceId} projectId={projectId} taskId={task.task_id} session={session} onStopped={() => void refresh()} />}
      {task.latest_control_receipt && <StopReceiptLine receipt={task.latest_control_receipt} />}
      {sessionId && task.status === "processing" && <StopDurableTaskButton spaceId={spaceId} sessionId={sessionId} taskId={task.task_id} session={session} onStopped={() => void refresh()} />}
      {sessionId && taskCreatedArtifacts(task).map(artifact => <InlineArtifactCard key={artifact.artifact_id} spaceId={spaceId} artifactId={artifact.artifact_id} filename={artifact.filename} {...(artifact.content_type ? { contentType: artifact.content_type } : {})} session={session} />)}
      {projectId && taskCitations(task).length > 0 && <CitationBadges citations={taskCitations(task)} spaceId={spaceId} projectId={projectId} session={session} />}
      {taskHostActions(task).length > 0 && <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: "var(--text2)" }}>Observed tool calls ({taskHostActions(task).length})</summary>
        <p style={{ color: "var(--text3)", fontSize: 11 }}>These records report whether Naelao&apos;s tool call succeeded. They do not independently confirm that an external service committed the change.</p>
        {taskHostActions(task).map(action => <div key={`${action.sequence}:${action.tool_name}`} style={{ display: "flex", gap: 8, justifyContent: "space-between", padding: "4px 0", fontSize: 11, overflowWrap: "anywhere" }}>
          <code>{action.tool_name}</code><span style={{ color: action.call_status === "succeeded" ? "var(--accent)" : "var(--danger, #dc2626)" }}>{action.call_status === "succeeded" ? "Tool call succeeded" : "Tool call failed"}{action.duration_ms !== undefined ? ` · ${action.duration_ms} ms` : ""}</span>
        </div>)}
      </details>}
      {sessionId && taskPendingItems(task, "pending_approval").map(approval => <InlineApprovalCard key={approval.approval_id} spaceId={spaceId} approval={approval} session={session} onResolved={() => void refresh()} />)}
      {sessionId && taskPendingItems(task, "deferred_approvals").map(approval => <InlineApprovalCard key={approval.approval_id} spaceId={spaceId} approval={approval} session={session} onResolved={() => void refresh()} />)}
      {sessionId && taskPendingItems(task, "pending_question").map(question => <InlineQuestionCard key={question.approval_id} spaceId={spaceId} question={question} session={session} onAnswered={() => void refresh()} />)}
      <small style={{ color: "var(--text3)" }}>Task record expires {task.expires_at}</small>
    </article>)}
    {nextCursor && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadMore()} disabled={loadingMore} style={{ marginTop: 8 }}>{loadingMore ? "Loading…" : "Load older tasks"}</button>}
    <div className="tp-section" style={{ marginTop: 14 }}>Delegated workers</div>
    {workerError ? <p role="status" className="workspace-tab-empty">Worker activity could not be loaded.</p> : workers.length === 0 ? <p className="workspace-tab-empty">No delegated workers for this conversation.</p> : workers.map(worker => <article className="settings-block" style={{ padding: 12, marginTop: 8 }} key={worker.id}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong style={{ overflowWrap: "anywhere" }}>{worker.goal.slice(0, 240)}</strong>
        <span>{workerActivityLabel(worker.status)}</span>
      </div>
      {worker.progress_note && <p style={{ color: "var(--text3)", overflowWrap: "anywhere" }}>{worker.progress_note.slice(0, 400)}</p>}
      {worker.error && <p role="alert" style={{ color: "var(--danger, #dc2626)", overflowWrap: "anywhere" }}>{worker.error.slice(0, 400)}</p>}
      {worker.result && <WorkerResultView result={worker.result} maxOutput={4_000} resolution={{ spaceId, session, sessionId, agentId, projectId,
        workerId: worker.id, onResolved: () => void refresh() }} />}
    </article>)}
    {goalError && <p role="status" className="workspace-tab-empty">Task graph and worker messages could not be loaded.</p>}
    {goals.map(goal => <details key={goal.id} className="settings-block" style={{ padding: 12, marginTop: 8 }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>Task graph · {goal.tasks.length} tasks</summary>
      {goal.routing && <div role="status" style={{ color: "var(--text3)", fontSize: 11, paddingTop: 4 }}>Selected topology: {goal.routing.mode.replaceAll("_", " ")} · concurrency {goal.routing.selectedConcurrency} of host limit {goal.routing.hostConcurrencyCeiling}{goal.routing.adjustmentReason ? ` · adaptive ${goal.routing.adjustmentReason.replaceAll("_", " ")}` : ""}</div>}
      {goal.decisionChangeCandidates?.map((candidate, index) => <div key={`${candidate.decision.id}:${candidate.decision.revision}:${index}`} role="status" style={{ border: "1px solid var(--border, #64748b44)", borderRadius: 6, padding: 7, marginTop: 6, color: "var(--text3)", fontSize: 11 }}>
        Review candidate: separate workers report changes to distinct files under Project decision {candidate.decision.id.slice(0, 48)} · revision {candidate.decision.revision}. This is an untrusted path-based signal, not proof of a semantic conflict or permission to publish. Review both branches and the current decision before integration.
        {candidate.tasks.map(task => <div key={task.id} style={{ paddingTop: 3 }}>{task.id}: {task.reportedPaths.join(", ")}</div>)}
      </div>)}
      {goal.tasks.map(task => <div key={task.id} style={{ padding: "6px 0", overflowWrap: "anywhere" }}>
        <strong>{task.title.slice(0, 240)}</strong> · {workerActivityLabel(task.status)}
        {(task.assigned_role || task.budget_tokens !== undefined) && <div style={{ color: "var(--text3)", fontSize: 11 }}>Worker plan: {task.assigned_role ? `${task.assigned_role.slice(0, 80)} role` : "worker"}{task.budget_tokens !== undefined ? ` · up to ${task.budget_tokens.toLocaleString()} output tokens` : ""}{task.runtime_capability ? ` · ${task.runtime_capability.slice(0, 64)} runtime recommendation` : ""}</div>}
        {task.redundancy_group && <div style={{ color: "var(--text3)", fontSize: 11 }}>Alternative investigation group: {task.redundancy_group}</div>}
        {task.cancellation && <div role="status" style={{ color: "var(--text3)", fontSize: 11 }}>{goalCancellationLabel(task.cancellation.status)}. {task.cancellation.effects === "unknown" ? "Effects may already have committed; cancellation does not reverse them." : "No worker dispatch was recorded."}{task.cancellation.reason ? ` ${task.cancellation.reason}` : ""}{task.late_result_available ? " A late worker result was retained." : ""}</div>}
        {task.acceptance_criteria?.length ? <div style={{ color: "var(--text3)", fontSize: 11 }}>Acceptance: {task.acceptance_criteria.map(item => item.slice(0, 240)).join(" · ")}</div> : null}
        {task.decision_review_reason
          ? <GoalDecisionHoldNotice reason={task.decision_review_reason} decisionRefs={task.decision_refs} projectId={projectId} productSlug={product.slug} />
          : task.decision_refs?.length ? <div style={{ color: "var(--text3)", fontSize: 11 }}>Project decisions: {task.decision_refs.map(ref => `${ref.id.slice(0, 48)} · revision ${ref.revision}`).join("; ")}</div> : null}
        {task.dispatch && <div style={{ color: "var(--text3)", fontSize: 11 }}>Worker dispatch: {task.dispatch.status.replaceAll("_", " ")}{task.dispatch.attempt ? ` · attempt ${task.dispatch.attempt}` : ""}</div>}
        <div style={{ color: "var(--text3)", fontSize: 11 }}>Verification: {task.verification?.outcome ?? (goal.verificationRequired ? "pending" : "not required")}{task.verification?.reason ? ` · ${task.verification.reason}` : ""}</div>
        {task.workspaceLineage && <GoalWorkspaceLineageView lineage={task.workspaceLineage} />}
        {task.dependencies.length > 0 && <div style={{ color: "var(--text3)" }}>Depends on: {task.dependencies.map(id => id.slice(0, 100)).join(", ")}</div>}
        {task.runtime && <div style={{ color: "var(--text3)", fontSize: 11 }}>Runtime: {task.runtime.capability ?? "worker execution"} · {task.runtime.status}{task.runtime.status === "waiting" && task.runtime.queuePosition !== undefined ? ` · queue position ${task.runtime.queuePosition}` : ""}{task.runtime.queueWaitMs !== undefined ? ` · waited ${formatElapsedTime(task.runtime.queueWaitMs)}` : ""}{task.runtime.executionMs !== undefined ? ` · ran ${formatElapsedTime(task.runtime.executionMs)}` : ""}</div>}
        {goal.fixers[task.id] && <div>Fixer: {workerActivityLabel(goal.fixers[task.id]!.status)}</div>}
      </div>)}
      {goal.escalations.slice(0, 30).map(item => <div key={item.taskId} style={{ color: "var(--danger, #dc2626)", paddingTop: 4 }}>{item.taskId.slice(0, 120)}: {item.nextAction.replaceAll("_", " ").slice(0, 160)}</div>)}
      {goal.messages.length > 0 && <details style={{ marginTop: 8 }}><summary>Worker messages ({goal.messages.length})</summary>{goal.messages.slice(-50).map(message => {
        const replyTarget = message.replyTo ? goal.messages.find(candidate => candidate.id === message.replyTo) : undefined;
        return <div key={`${message.sender}:${message.id}`} style={{ marginTop: 5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          <strong>{message.kind.slice(0, 40)}</strong>: {message.text.slice(0, 1000)}
          {message.replyTo && <div style={{ color: "var(--text3)", fontSize: 10 }}>↳ Reply to {replyTarget ? `${replyTarget.kind}: ${replyTarget.text.slice(0, 160)}` : message.replyTo}</div>}
        </div>;
      })}</details>}
    </details>)}
  </section>;
}

/** Config tab: a run's OWN agent's policy override when one is selected in a project thread
 *  (falls back to space-wide when the agent has none of its own — same as the backend), else the
 *  space-wide assistant policy. Deliberately compact — the full page (dashboard/assistant, or
 *  /agents/:id for a single agent) is one click away for anyone who wants the fuller explanation
 *  of each of the four modes; this tab is "what is it set to, can I flip autonomy, can I edit the
 *  allowlist," not a re-implementation of that page. */
function ConfigPanel({
  spaceId,
  session,
  agentId,
  isChildSpace,
  projectId,
}: {
  spaceId: string;
  session: SessionCredentials;
  agentId?: string | null | undefined;
  isChildSpace: boolean;
  projectId?: string | null | undefined;
}) {
  const product = useProduct();
  const [canEdit, setCanEdit] = React.useState(false);
  const [spacePolicy, setSpacePolicy] = React.useState<AssistantPolicy | null>(null);
  const [agentPolicy, setAgentPolicy] = React.useState<AgentPolicy | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // Every operation the agent could call, for the "browse all tools" list under the pre-approved
  // editor — same data the Skills tab reads, fetched independently here since a person configuring
  // policy shouldn't have to first visit a different tab to know what's even callable.
  const [catalogue, setCatalogue] = React.useState<OperationGroup[] | undefined>(undefined);

  const scoped = Boolean(agentId);

  React.useEffect(() => {
    let cancelled = false;
    getAssistantCapabilities(spaceId, session, projectId ?? undefined)
      .then((caps) => {
        if (cancelled) return;
        setCatalogue(caps.prebuilts.map((p) => ({ script: p.name, description: p.description, operations: p.operations })));
      })
      .catch(() => { if (!cancelled) setCatalogue([]); });
    return () => { cancelled = true; };
  }, [spaceId, session, projectId]);

  React.useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    const loaders: Promise<unknown>[] = [
      scoped
        ? getAgentPolicy(spaceId, agentId!, session).then((p) => { if (!cancelled) setAgentPolicy(p); })
        : getAssistantPolicy(spaceId, session).then((p) => { if (!cancelled) setSpacePolicy(p); }),
    ];
    if (isChildSpace) {
      loaders.push(
        listMySpaces(product.space_id, session)
          .then((list) => list.find((b) => b.id === spaceId) ?? null)
          .then((b) => { if (!cancelled) setCanEdit(canManageSpaceSettings(true, b?.role)); })
      );
    } else {
      setCanEdit(false);
    }
    Promise.allSettled(loaders).catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, session, agentId, isChildSpace, product.space_id]);

  async function setSpaceMode(mode: AssistantPolicy["approval_mode"]) {
    setSaving(true);
    try {
      setSpacePolicy(await updateAssistantPolicy(spaceId, session, { approval_mode: mode }));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setSaving(false);
    }
  }
  async function setAgentMode(mode: AgentPolicy["approval_mode"]) {
    setSaving(true);
    try {
      setAgentPolicy(await updateAgentPolicy(spaceId, agentId!, session, { approval_mode: mode }));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setSaving(false);
    }
  }

  const actions = scoped ? agentPolicy?.auto_approved_actions ?? [] : spacePolicy?.auto_approved_actions ?? [];
  const currentMode = scoped ? agentPolicy?.approval_mode : spacePolicy?.approval_mode;
  const currentAutonomy = scoped ? presentAutonomyPolicy(agentPolicy) : presentAutonomyPolicy(spacePolicy);

  return (
    <>
      <div className="tp-section">{scoped ? "This Agent's Autonomy" : "Assistant Autonomy"}</div>
      <div style={{ padding: "0 14px 8px" }}>
        {!currentMode && !loadError && <div style={{ fontSize: 12, color: "var(--text3)" }}>Loading…</div>}
        {currentMode && (
          <div style={{ fontSize: 11.5, color: "var(--text3)", marginBottom: 8 }}>
            {currentAutonomy.explanation}
          </div>
        )}
        {currentMode && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(["always_ask", "yolo"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={mode === currentMode ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                style={{ padding: "3px 8px", fontSize: 11 }}
                disabled={saving || !canEdit || mode === currentMode}
                onClick={() => void (scoped ? setAgentMode(mode) : setSpaceMode(mode))}
              >
                {mode === "always_ask" ? "Ask first" : "Run within limits"}
              </button>
            ))}
          </div>
        )}
        {loadError && <div style={{ fontSize: 11.5, color: "#dc2626", marginTop: 6 }}>{loadError}</div>}
      </div>
      <div className="tp-section">Pre-approved actions</div>
      <div style={{ padding: "0 14px 8px" }}>
        <ApprovedActionsEditor
          actions={actions}
          canEdit={canEdit}
          busy={saving}
          catalogue={catalogue}
          onAdd={(a) =>
            void (scoped
              ? updateAgentPolicy(spaceId, agentId!, session, { auto_approved_actions: [...actions, a] }).then(setAgentPolicy)
              : updateAssistantPolicy(spaceId, session, { auto_approved_actions: [...actions, a] }).then(setSpacePolicy))
          }
          onRemove={(a) =>
            void (scoped
              ? updateAgentPolicy(spaceId, agentId!, session, { auto_approved_actions: actions.filter((x) => x !== a) }).then(setAgentPolicy)
              : updateAssistantPolicy(spaceId, session, { auto_approved_actions: actions.filter((x) => x !== a) }).then(setSpacePolicy))
          }
        />
      </div>
      {!isChildSpace ? null : (
        <div style={{ padding: "4px 14px 10px" }}>
          <Link
            href={scoped ? `/p/${product.slug}/agents/${encodeURIComponent(agentId!)}` : `/p/${product.slug}/dashboard/assistant`}
            style={{ fontSize: 11.5, color: "var(--accent)", textDecoration: "none" }}
          >
            Full settings →
          </Link>
        </div>
      )}
    </>
  );
}

/** Search and export cover everything fetched; rows are drawn a page at a time. */
const MEMORY_PANEL_LIMIT = 2_000;
export const MEMORY_PAGE = 100;

const memoryText = (m: MemoryFact) => typeof m.value === "string" ? m.value : JSON.stringify(m.value);

export function filterMemory(memory: MemoryFact[], search: string): MemoryFact[] {
  const needle = search.trim().toLowerCase();
  return needle ? memory.filter((m) => `${m.key} ${memoryText(m)}`.toLowerCase().includes(needle)) : memory;
}

export function MemoryRow({ memory: m, draft, busy, onDraft, onSave, onForget }: {
  memory: MemoryFact; draft: string | null; busy: boolean;
  onDraft: (value: string | null) => void; onSave: (value: string) => void; onForget: () => void;
}) {
  return (
    <div className="memory-item" style={{ padding: "4px 14px" }}>
      <span className="memory-key">{m.key}</span>
      {draft !== null ? (
        <form style={{ display: "flex", gap: 6, flex: 1 }} onSubmit={(e) => { e.preventDefault(); if (draft.trim()) onSave(draft.trim()); }}>
          <input className="form-input" autoFocus aria-label={`New value for ${m.key}`} value={draft}
            onChange={(e) => onDraft(e.target.value)} style={{ fontSize: 12, padding: "3px 6px", flex: 1, minWidth: 0 }} />
          <button type="submit" disabled={busy} style={{ fontSize: 11 }}>Save</button>
          <button type="button" onClick={() => onDraft(null)} style={{ fontSize: 11 }}>Cancel</button>
        </form>
      ) : (
        <>
          <span className="memory-val">{memoryText(m)}</span>
          {m.source_chat ? <span style={{ marginLeft: 8, fontSize: 11, color: "var(--text3)" }}>from “{m.source_chat}”</span> : null}
          {m.id && m.editable ? (
            <button type="button" aria-label={`Edit ${m.key}`} onClick={() => onDraft(memoryText(m))} style={{ marginLeft: 8, fontSize: 11 }}>Edit</button>
          ) : null}
          {m.id && m.deletable ? (
            <button type="button" disabled={busy} aria-label={`Forget ${m.key}`} onClick={onForget} style={{ marginLeft: 8, fontSize: 11 }}>{busy ? "Removing…" : "Forget"}</button>
          ) : null}
        </>
      )}
    </div>
  );
}

function MemoryPanel({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const [memory, setMemory] = React.useState<MemoryFact[] | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [editing, setEditing] = React.useState<{ id: string; value: string } | null>(null);
  const reload = React.useCallback(() => getAssistantMemory(spaceId, session, MEMORY_PANEL_LIMIT).then(setMemory), [spaceId, session]);
  React.useEffect(() => {
    let cancelled = false;
    getAssistantMemory(spaceId, session, MEMORY_PANEL_LIMIT).then((m) => { if (!cancelled) setMemory(m); }).catch(() => { if (!cancelled) setMemory([]); });
    return () => { cancelled = true; };
  }, [spaceId, session]);
  const change = (id: string, work: Promise<unknown>, failure: string) => {
    setBusyId(id);
    setError(null);
    void work.then(() => { setEditing(null); return reload(); }).catch(() => setError(failure)).finally(() => setBusyId(null));
  };
  const shown = memory && filterMemory(memory, search);
  const [drawn, setDrawn] = React.useState(MEMORY_PAGE);
  const exportAll = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(memory, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "memory.json";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <div className="tp-section">Facts</div>
      {memory?.length ? (
        <div style={{ display: "flex", gap: 6, padding: "4px 14px" }}>
          <input className="form-input" type="search" aria-label="Search memory" placeholder="Search" value={search}
            onChange={(e) => setSearch(e.target.value)} style={{ fontSize: 12, padding: "5px 8px", flex: 1, minWidth: 0 }} />
          <button type="button" onClick={exportAll} style={{ fontSize: 11 }}>Export</button>
        </div>
      ) : null}
      {shown === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : shown.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>{memory?.length ? "Nothing matches." : "No memory recorded yet."}</div>
      ) : (
        shown.slice(0, drawn).map((m) => (
          <MemoryRow key={m.id ?? `${m.source ?? m.category}:${m.key}`} memory={m} busy={busyId === m.id}
            draft={editing && editing.id === m.id ? editing.value : null}
            onDraft={(value) => setEditing(value === null ? null : { id: m.id!, value })}
            onSave={(value) => change(m.id!, editAssistantMemory(spaceId, m.id!, value, session), "Could not save this memory.")}
            onForget={() => change(m.id!, deleteAssistantMemory(spaceId, m.category, m.id!, session), "Could not remove this memory.")} />
        ))
      )}
      {shown && shown.length > drawn ? (
        <button type="button" onClick={() => setDrawn(drawn + MEMORY_PAGE)} style={{ margin: "4px 14px", fontSize: 11 }}>Show more ({shown.length - drawn} left)</button>
      ) : null}
      {error ? <div role="alert" style={{ padding: "4px 14px", fontSize: 11.5, color: "#dc2626" }}>{error}</div> : null}
    </>
  );
}

// Phase 3 item 27/28 — a REAL editing UI, not just a read-only list: create/edit/pause-resume/
// delete, next-run display, and per-job recent-fire history. Deliberately goal-only for creation
// (no script_name field) — a script-direct-fire job is what the assistant itself sets up via the
// dynamic-workflow prebuilt (script.find/distill first), not something a person hand-types a raw
// script name for in a narrow side panel; goal-based dispatch (the same shape the default
// revenue-review/leadgen crons already use) is the one a human writes in plain language.
function CronForm({
  spaceId,
  session,
  projectId,
  initial,
  onSaved,
  onCancel,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string | null | undefined;
  initial?: ScheduledJob;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const isEdit = Boolean(initial);
  const [name, setName] = React.useState(initial?.name ?? "");
  const [cronExpr, setCronExpr] = React.useState(initial?.cron_expression ?? "0 9 * * 1");
  const [goal, setGoal] = React.useState(initial?.goal ?? "");
  const [approvedActions, setApprovedActions] = React.useState((initial?.approved_actions ?? []).join(", "));
  const [maxRunCredits, setMaxRunCredits] = React.useState(String(initial?.max_run_credits ?? 0));
  const [quietHoursStart, setQuietHoursStart] = React.useState(initial?.quiet_hours_start ?? "");
  const [quietHoursEnd, setQuietHoursEnd] = React.useState(initial?.quiet_hours_end ?? "");
  const [quietHoursTimezone, setQuietHoursTimezone] = React.useState(initial?.quiet_hours_timezone ?? "UTC");
  const localZone = React.useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const [tz, setTz] = React.useState(initial ? initial.tz ?? "UTC" : localZone);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function submit() {
    if (!name.trim() || !cronExpr.trim() || !goal.trim()) {
      setError("Name, schedule, and goal are all required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const parsedRunCredits = Number(maxRunCredits);
      const actions = approvedActions.trim() ? approvedActions.split(",").map(value => value.trim()).filter(Boolean) : [];
      if (!Number.isSafeInteger(parsedRunCredits) || parsedRunCredits < 0 || parsedRunCredits > 1_000_000
        || actions.length > 64 || new Set(actions).size !== actions.length || actions.some(action => !/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(action))
        || actions.length > 0 && parsedRunCredits === 0) {
        throw new Error("Use unique operation names and a per-run ceiling of 1–1,000,000 credits when granting actions.");
      }
      if (isEdit && initial) {
        await updateScheduledJob(spaceId, initial.id, session, { name, cron_expression: cronExpr, tz, goal, quiet_hours_start: quietHoursStart, quiet_hours_end: quietHoursEnd, quiet_hours_timezone: quietHoursTimezone,
          approved_actions: actions, max_run_credits: parsedRunCredits });
      } else {
        await createScheduledJob(spaceId, session, { name, cron_expression: cronExpr, tz, goal, quiet_hours_start: quietHoursStart, quiet_hours_end: quietHoursEnd, quiet_hours_timezone: quietHoursTimezone,
          approved_actions: actions, max_run_credits: parsedRunCredits, ...(projectId ? { project_id: projectId } : {}) });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="cron-item" style={{ borderStyle: "dashed" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <input
          className="form-input"
          placeholder="Name (e.g. Weekly revenue review)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ fontSize: 12, padding: "5px 8px" }}
        />
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <label style={{ fontSize: 11, color: "var(--text3)" }}>Quiet</label>
          <input aria-label="Quiet hours start" type="time" className="form-input" value={quietHoursStart} onChange={(e) => setQuietHoursStart(e.target.value)} />
          <span style={{ fontSize: 11, color: "var(--text3)" }}>to</span>
          <input aria-label="Quiet hours end" type="time" className="form-input" value={quietHoursEnd} onChange={(e) => setQuietHoursEnd(e.target.value)} />
          <input aria-label="Quiet hours timezone" className="form-input" placeholder="UTC" value={quietHoursTimezone} onChange={(e) => setQuietHoursTimezone(e.target.value)} />
        </div>
        <div style={{ fontSize: 10, color: "var(--text3)" }}>Optional local-time window. Due runs wait until quiet hours end; missed ticks coalesce into one run.</div>
        <input
          className="form-input"
          placeholder="Cron expression (e.g. 0 9 * * 1)"
          value={cronExpr}
          onChange={(e) => setCronExpr(e.target.value)}
          style={{ fontSize: 12, padding: "5px 8px", fontFamily: "monospace" }}
        />
        <label style={{ fontSize: 11, color: "var(--text2)" }}>Time zone for the schedule
          <input className="form-input" list="cron-zones" value={tz} onChange={(event) => setTz(event.target.value)} aria-label="Schedule time zone" style={{ fontSize: 12, padding: "5px 8px" }} />
          <datalist id="cron-zones">{Intl.supportedValuesOf("timeZone").map((zone) => <option key={zone} value={zone} />)}</datalist>
        </label>
        <textarea
          className="form-input"
          placeholder="What should the assistant do when this fires?"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          rows={3}
          style={{ fontSize: 12, padding: "5px 8px", resize: "vertical" }}
        />
        <label style={{ fontSize: 11, color: "var(--text2)" }}>Owner-approved autonomous operations (comma separated)
          <input className="form-input" value={approvedActions} onChange={event => setApprovedActions(event.target.value)} placeholder="Leave empty for read-safe operations only" aria-label="Owner-approved autonomous operations" />
        </label>
        <label style={{ fontSize: 11, color: "var(--text2)" }}>Per-run credit ceiling (0 = no additional job ceiling)
          <input className="form-input" type="number" min={0} max={1_000_000} step={1} value={maxRunCredits} onChange={event => setMaxRunCredits(event.target.value)} aria-label="Per-run credit ceiling" />
        </label>
        <div style={{ fontSize: 10, color: "var(--text3)" }}>Only exact operations enabled on this agent can be approved. Host mandatory approval gates still apply. Any added action requires a positive per-run credit ceiling; changes revoke the prior job revision before the next action.</div>
        {error && <div style={{ fontSize: 11, color: "#dc2626" }}>{error}</div>}
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={saving}
            onClick={() => void submit()}
            style={{ fontSize: 11 }}
          >
            {saving ? "Saving…" : isEdit ? "Save" : "Create"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={onCancel} style={{ fontSize: 11 }}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function CronChanges({ spaceId, job, session }: { spaceId: string; job: ScheduledJob; session: SessionCredentials }) {
  const [changes, setChanges] = React.useState<RevisionChange[]>([]);
  React.useEffect(() => {
    let cancelled = false;
    listScheduledJobRevisions(spaceId, job, session)
      .then((revisions) => { if (!cancelled) setChanges(revisionChanges(revisions)); })
      .catch(() => { if (!cancelled) setChanges([]); });
    return () => { cancelled = true; };
  }, [spaceId, job, session]);
  if (changes.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "6px 0 0", borderTop: "1px solid var(--border)", marginTop: 6 }}>
      {changes.map((change) => (
        <div key={change.id} style={{ fontSize: 10.5, overflowWrap: "anywhere" }}>
          <div style={{ fontWeight: 500 }}>{change.title}</div>
          {change.changes.map((line) => <div key={line} style={{ color: "var(--text3)" }}>{line}</div>)}
          {change.chatId ? <a href={"/sessions/" + encodeURIComponent(change.chatId)} style={{ textDecoration: "underline" }}>Open the chat it came from</a> : null}
        </div>
      ))}
    </div>
  );
}

function CronRunHistory({ spaceId, jobId, session, canReconcile }: {
  spaceId: string; jobId: string; session: SessionCredentials; canReconcile: boolean;
}) {
  const [runs, setRuns] = React.useState<ScheduledJobRun[] | null>(null);
  const [evidence, setEvidence] = React.useState<Record<string, string>>({});
  const [resolvingId, setResolvingId] = React.useState<string | null>(null);
  const [reconcileError, setReconcileError] = React.useState<string | null>(null);
  const reload = React.useCallback(() => {
    listScheduledJobRuns(spaceId, jobId, session, 10)
      .then(setRuns)
      .catch(() => setRuns([]));
  }, [spaceId, jobId, session]);
  React.useEffect(() => {
    let cancelled = false;
    listScheduledJobRuns(spaceId, jobId, session, 10)
      .then((r) => { if (!cancelled) setRuns(r); })
      .catch(() => { if (!cancelled) setRuns([]); });
    return () => { cancelled = true; };
  }, [spaceId, jobId, session]);
  async function resolveRun(run: ScheduledJobRun, resolution: "effect_completed" | "verified_no_effect") {
    if (!run.run_id) return;
    const note = (evidence[run.id] ?? "").trim();
    if (note.length < 20) {
      setReconcileError("Add at least 20 characters describing the state you checked.");
      return;
    }
    setResolvingId(run.id);
    setReconcileError(null);
    try {
      await reconcileScheduledJobRun(spaceId, session, { jobId, runId: run.run_id, resolution, evidence: note });
      reload();
    } catch (error) {
      setReconcileError(error instanceof Error ? error.message : "Couldn't reconcile this run.");
    } finally {
      setResolvingId(null);
    }
  }
  if (runs === null) return <div style={{ fontSize: 11, color: "var(--text3)", padding: "4px 0" }}>Loading…</div>;
  if (runs.length === 0) return <div style={{ fontSize: 11, color: "var(--text3)", padding: "4px 0" }}>No fires recorded yet.</div>;
  // Watchdog: is the MOST RECENT run anomalously slow against this job's own recent history?
  // Only ever flags the newest row, never every slow-looking one, so it reads as "something
  // changed" rather than a permanent warning on a job that's simply always been this slow.
  const anomaly = detectRuntimeAnomaly(runs);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3, padding: "6px 0 0", borderTop: "1px solid var(--border)", marginTop: 6 }}>
      {anomaly && (
        <div style={{ fontSize: 10.5, color: "#d97706", padding: "0 0 4px" }}>
          ⚠ Last run took {anomaly.latest_ms}ms — {anomaly.ratio.toFixed(1)}x its recent average ({anomaly.average_ms}ms).
        </div>
      )}
      {runs.map((r) => (
        <div key={r.id} style={{ fontSize: 10.5 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span style={{ color: r.outcome_status === "outcome_unknown" ? "#d97706" : r.skipped_busy || r.outcome_status === "skipped" ? "var(--text3)" : r.ok || r.outcome_status === "reconciled_completed" ? "#16a34a" : "#dc2626", fontWeight: 500, flexShrink: 0 }}>
              {r.outcome_status === "outcome_unknown" ? "Outcome unknown" : r.outcome_status === "reconciled_completed" ? "Reconciled complete" : r.outcome_status === "reconciled_no_effect" ? "Reconciled: no effect" : r.skipped_busy ? "Skipped (busy)" : r.outcome_status === "skipped" ? "Skipped" : r.ok ? "OK" : "Failed"}
            </span>
            <span style={{ color: "var(--text3)", flexShrink: 0 }}>{new Date(r.fired_at).toLocaleString()}</span>
            {r.duration_ms != null && <span style={{ color: "var(--text3)", flexShrink: 0 }}>{r.duration_ms}ms</span>}
            {r.cost_credits != null && <span style={{ color: "var(--text3)", flexShrink: 0 }}>{r.cost_credits} credits</span>}
            {r.error && <span style={{ color: r.outcome_status === "outcome_unknown" ? "#b45309" : "#dc2626", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.error}>{r.error}</span>}
          </div>
          {r.run_id && <div style={{ color: "var(--text3)", fontFamily: "monospace", fontSize: 9.5, overflowWrap: "anywhere" }}>Run: {r.run_id}</div>}
          {r.resolution_note && <div style={{ color: "var(--text3)", overflowWrap: "anywhere" }}>Reconciliation evidence: {r.resolution_note}</div>}
          {r.outcome_status === "outcome_unknown" && canReconcile && (
            <div style={{ display: "grid", gap: 4, margin: "5px 0", padding: 6, border: "1px solid var(--border)", borderRadius: 6 }}>
              <div style={{ color: "#b45309" }}>Check the target system before resolving. “No effect” allows the next due sweep to run.</div>
              <textarea
                aria-label="Reconciliation evidence"
                value={evidence[r.id] ?? ""}
                onChange={(event) => setEvidence((current) => ({ ...current, [r.id]: event.target.value }))}
                placeholder="Describe what you checked and when (at least 20 characters)."
                rows={2}
                style={{ width: "100%", fontSize: 10.5, resize: "vertical" }}
              />
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={resolvingId === r.id} onClick={() => void resolveRun(r, "effect_completed")}>Confirm completed</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={resolvingId === r.id} onClick={() => void resolveRun(r, "verified_no_effect")}>Confirm no effect</button>
              </div>
            </div>
          )}
        </div>
      ))}
      {reconcileError && <div role="alert" style={{ color: "#dc2626", fontSize: 10.5 }}>{reconcileError}</div>}
    </div>
  );
}

function CronsPanel({
  spaceId,
  session,
  projectId,
  isChildSpace,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string | null | undefined;
  isChildSpace: boolean;
}) {
  const product = useProduct();
  const [crons, setCrons] = React.useState<ScheduledJob[] | null>(null);
  const [cronError, setCronError] = React.useState<string | null>(null);
  const [canEdit, setCanEdit] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [historyId, setHistoryId] = React.useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    setCronError(null);
    listScheduledJobs(spaceId, session, { projectId: projectId ?? null })
      .then(setCrons)
      .catch(error => { setCrons([]); setCronError(error instanceof Error ? error.message : "Couldn't load scheduled jobs."); });
  }, [spaceId, session, projectId]);
  React.useEffect(() => {
    setCrons(null);
    load();
  }, [load]);

  React.useEffect(() => {
    let cancelled = false;
    if (!isChildSpace) {
      setCanEdit(false);
      return;
    }
    listMySpaces(product.space_id, session)
      .then((list) => list.find((b) => b.id === spaceId) ?? null)
      .then((b) => { if (!cancelled) setCanEdit(canManageSpaceSettings(true, b?.role)); })
      .catch(() => { if (!cancelled) setCanEdit(false); });
    return () => { cancelled = true; };
  }, [spaceId, session, isChildSpace, product.space_id]);

  async function toggle(job: ScheduledJob) {
    setBusyId(job.id);
    try {
      await toggleScheduledJob(spaceId, job.id, session, !job.enabled);
      load();
    } catch (error) {
      setCronError(error instanceof Error ? error.message : "Couldn't change this schedule.");
    } finally {
      setBusyId(null);
    }
  }

  async function decide(job: ScheduledJob, decision: "approve" | "reject") {
    if (!job.pending_change) return;
    setBusyId(job.id);
    try {
      await decideScheduledJobChange(spaceId, job, job.pending_change.revision_id, decision, session);
      load();
    } catch (error) {
      setCronError(error instanceof Error ? error.message : "Couldn't decide this change.");
    } finally {
      setBusyId(null);
    }
  }

  async function doDelete(job: ScheduledJob) {
    if (confirmDeleteId !== job.id) {
      setConfirmDeleteId(job.id);
      setTimeout(() => setConfirmDeleteId((cur) => (cur === job.id ? null : cur)), 4000);
      return;
    }
    setConfirmDeleteId(null);
    setBusyId(job.id);
    try {
      await deleteScheduledJob(spaceId, job.id, session);
      load();
    } catch (error) {
      setCronError(error instanceof Error ? error.message : "Couldn't remove this schedule.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>Bot routines</span>
        {canEdit && !creating && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ fontSize: 10.5, padding: "2px 7px" }}
            onClick={() => setCreating(true)}
          >
            + New
          </button>
        )}
      </div>
      <div style={{ padding: "0 10px 8px" }}>
        {creating && (
          <CronForm
            spaceId={spaceId}
            session={session}
            projectId={projectId ?? null}
            onCancel={() => setCreating(false)}
            onSaved={() => { setCreating(false); load(); }}
          />
        )}
        {cronError ? <div role="alert"><p>{cronError}</p><button className="btn btn-ghost btn-sm" onClick={load}>Retry</button></div> : crons === null ? (
          <div style={{ fontSize: 12, color: "var(--text3)", padding: "4px 4px" }}>Loading…</div>
        ) : crons.length === 0 && !creating ? (
          <div style={{ fontSize: 12, color: "var(--text3)", padding: "4px 4px" }}>No scheduled jobs.</div>
        ) : (
          crons.map((job) =>
            editingId === job.id ? (
              <CronForm
                key={job.id}
                spaceId={spaceId}
                session={session}
                projectId={projectId}
                initial={job}
                onCancel={() => setEditingId(null)}
                onSaved={() => { setEditingId(null); load(); }}
              />
            ) : (
              <div className="cron-item" key={job.id}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2, gap: 6 }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)" }}>{job.name}</div>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    {/* Watchdog: it fired before and the fire that should have followed is well
                        past due — the sweep genuinely isn't reaching this job, not just "not yet
                        due" (next_run_at can never itself be in the past — see isJobOverdue). */}
                    {!isWithinScheduledQuietHours({ start: job.quiet_hours_start, end: job.quiet_hours_end, timeZone: job.quiet_hours_timezone }, Date.now())
                      && isJobOverdue(Boolean(job.enabled), job.cron_expression, job.last_run_at ? new Date(job.last_run_at).getTime() : null, Date.now()) && (
                      <span className="badge badge-red" style={{ fontSize: 9 }} title="Enabled, but the sweep hasn't reached this job in longer than expected">
                        Overdue
                      </span>
                    )}
                    <span className={`badge ${job.enabled ? "badge-green" : "badge-amber"}`} style={{ fontSize: 9 }}>
                      {job.enabled ? "Active" : "Paused"}
                    </span>
                  </div>
                </div>
                <div className="cron-expr">{job.cron_expression}{job.tz && job.tz !== "UTC" ? ` · ${job.tz}` : ""}</div>
                {job.pending_change && (
                  <div role="status" style={{ fontSize: 11, color: "var(--text2)", marginTop: 4, padding: "6px 8px", border: "1px solid #d97706", borderRadius: 6, overflowWrap: "anywhere" }}>
                    <strong>{job.pending_change.author_kind === "bot" ? "The bot asked for a change" : "A change is waiting"}</strong>
                    {job.pending_change.cron_expression && job.pending_change.cron_expression !== job.cron_expression && <div>New schedule: <code>{job.pending_change.cron_expression}</code></div>}
                    {job.pending_change.tz && job.pending_change.tz !== (job.tz ?? "UTC") && <div>New time zone: {job.pending_change.tz}</div>}
                    {job.pending_change.goal !== null && job.pending_change.goal !== job.goal && <div>New instructions: {job.pending_change.goal}</div>}
                    {job.pending_change.can_decide ? (
                      <div style={{ display: "flex", gap: 5, marginTop: 5 }}>
                        {(["approve", "reject"] as const).map((decision) => (
                          <button key={decision} type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, padding: "2px 7px" }} disabled={busyId === job.id} onClick={() => void decide(job, decision)}>
                            {decision === "approve" ? "Approve" : "Reject"}
                          </button>
                        ))}
                      </div>
                    ) : <div>Only the bot owner can approve it.</div>}
                  </div>
                )}
                {job.quiet_hours_start && job.quiet_hours_end && (
                  <div style={{ fontSize: 10, color: "var(--text3)", marginTop: 2 }}>
                    Quiet {job.quiet_hours_start}–{job.quiet_hours_end} ({job.quiet_hours_timezone || "UTC"})
                  </div>
                )}
                {job.enabled && job.next_run_at != null && (
                  <div style={{ fontSize: 11, color: "var(--text3)", marginTop: 2 }}>
                    Next due: {new Date(job.next_run_at).toLocaleString()}{job.quiet_hours_start && job.quiet_hours_end ? " (quiet hours may defer)" : ""}
                  </div>
                )}
                {job.last_run_at && (
                  <div style={{ fontSize: 11, color: "var(--text3)", marginTop: 2 }}>
                    Last run: {new Date(job.last_run_at).toLocaleString()}
                  </div>
                )}
                {job.consecutive_failures > 0 && (
                  <div style={{ fontSize: 11, color: "#d97706", marginTop: 2 }}>{job.consecutive_failures} consecutive failure(s)</div>
                )}
                <div style={{ display: "flex", gap: 5, marginTop: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: 10.5, padding: "2px 7px" }}
                    onClick={() => setHistoryId((cur) => (cur === job.id ? null : job.id))}
                  >
                    {historyId === job.id ? "Hide history" : "History"}
                  </button>
                  {canEdit && (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ fontSize: 10.5, padding: "2px 7px" }}
                        disabled={busyId === job.id}
                        onClick={() => void toggle(job)}
                      >
                        {job.enabled ? "Pause" : "Resume"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ fontSize: 10.5, padding: "2px 7px" }}
                        onClick={() => setEditingId(job.id)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        style={{ fontSize: 10.5, padding: "2px 7px" }}
                        disabled={busyId === job.id}
                        onClick={() => void doDelete(job)}
                      >
                        {confirmDeleteId === job.id ? "Confirm delete?" : "Delete"}
                      </button>
                    </>
                  )}
                </div>
                {historyId === job.id && <CronChanges spaceId={spaceId} job={job} session={session} />}
                {historyId === job.id && <CronRunHistory spaceId={spaceId} jobId={job.id} session={session} canReconcile={canEdit} />}
              </div>
            )
          )
        )}
      </div>
    </>
  );
}

function ChannelsPanel({
  spaceId,
  session,
  projectId,
  isChildSpace,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string | null | undefined;
  isChildSpace: boolean;
}) {
  const product = useProduct();
  const [channels, setChannels] = React.useState<ChannelLink[] | null>(null);
  const [canManage, setCanManage] = React.useState(false);
  const [showConnect, setShowConnect] = React.useState(false);
  const [agentMail,setAgentMail]=React.useState<{connections:Array<{id:string;mode:string;address:string;status:string;receivedMessages:number;sentMessages:number;activity30d:"active"|"idle";lastActivityAt:string|null}>;lastProvisioningFailure?:{errorCode:string|null;occurredAt:string}}|null>(null);
  const [agentMailInbox,setAgentMailInbox]=React.useState("");
  const [agentMailKey,setAgentMailKey]=React.useState("");
  const [agentMailBusy,setAgentMailBusy]=React.useState(false);
  const [agentMailProvisionBusy,setAgentMailProvisionBusy]=React.useState(false);
  const [agentMailQuote,setAgentMailQuote]=React.useState<{quoteId:string;region:string;credits:number;priceVersion:string;
    maxCreditsPerOperation:number;renewalCredits:number|null;renewalPriceVersion:string|null;renewalMaxCreditsPerOperation:number|null;
    maxCreditsPerPeriod:number;autoRenewAvailable:boolean;expiresAt:string}|null>(null);
  const [agentMailError,setAgentMailError]=React.useState<string|null>(null);
  const [agentMailLoadError,setAgentMailLoadError]=React.useState<string|null>(null);

  const load = React.useCallback(() => {
    listAssistantChannels(spaceId, session, { projectId: projectId ?? null }).then(setChannels).catch(() => setChannels([]));
  }, [spaceId, session, projectId]);
  React.useEffect(() => { setChannels(null); load(); }, [load]);
  const loadAgentMail=React.useCallback(()=>assistantMailApi<{connections:Array<{id:string;mode:string;address:string;status:string;receivedMessages:number;sentMessages:number;activity30d:"active"|"idle";lastActivityAt:string|null}>;lastProvisioningFailure?:{errorCode:string|null;occurredAt:string}}>(spaceId,session,{action:"agentmail-status",...(projectId?{projectId}:{})})
    .then(value=>{setAgentMail(value);setAgentMailLoadError(null);}).catch(error=>{setAgentMail(null);setAgentMailLoadError(error instanceof Error?error.message:"AgentMail status is unavailable.");}),[spaceId,session,projectId]);
  React.useEffect(()=>{setAgentMail(null);setAgentMailQuote(null);loadAgentMail();},[loadAgentMail]);
  const connectAgentMail=async()=>{
    if(!agentMailInbox.trim()||!agentMailKey.trim())return;
    setAgentMailBusy(true);setAgentMailError(null);
    try{
      await assistantMailApi(spaceId,session,{action:"agentmail-connect",...(projectId?{projectId}:{}),inbox_id:agentMailInbox.trim(),api_key:agentMailKey.trim()},true);
      setAgentMailKey("");setAgentMailInbox("");await loadAgentMail();
    }catch(error){setAgentMailError(error instanceof Error?error.message:"Unable to connect AgentMail inbox");}
    finally{setAgentMailBusy(false);}
  };
  const quoteAgentMail=async()=>{
    setAgentMailProvisionBusy(true);setAgentMailError(null);setAgentMailQuote(null);
    try{
      const quote=await assistantMailApi<NonNullable<typeof agentMailQuote>>(spaceId,session,
        {action:"agentmail-quote",...(projectId?{projectId}:{})},true);
      setAgentMailQuote(quote);
    }catch(error){setAgentMailError(error instanceof Error?error.message:"Unable to get a managed inbox quote");}
    finally{setAgentMailProvisionBusy(false);}
  };
  const provisionAgentMail=async()=>{
    if(!agentMailQuote||Date.parse(agentMailQuote.expiresAt)<=Date.now()){
      setAgentMailError("This managed inbox quote has expired. Get a new quote before provisioning.");
      setAgentMailQuote(null);
      return;
    }
    const renewal=agentMailQuote.autoRenewAvailable
      ? ` Scheduled renewal is ${agentMailQuote.renewalCredits!.toLocaleString()} Naelao credits (${agentMailQuote.renewalPriceVersion}); its maximum reservation is ${agentMailQuote.renewalMaxCreditsPerOperation!.toLocaleString()} credits within a ${agentMailQuote.maxCreditsPerPeriod.toLocaleString()} credit 30 day mandate.`
      : " No exact renewal price is active, so the mailbox will not auto-renew and will enter retirement review at the paid-period boundary.";
    if(!window.confirm(`Provision a managed AgentMail inbox for exactly ${agentMailQuote.credits.toLocaleString()} Naelao credits (${agentMailQuote.priceVersion}) in ${agentMailQuote.region.toUpperCase()}? It will use this Space's organization credit quota. Maximum reservation is ${agentMailQuote.maxCreditsPerOperation.toLocaleString()} credits.${renewal}`))return;
    setAgentMailProvisionBusy(true);setAgentMailError(null);
    try{
      await assistantMailApi(spaceId,session,{action:"agentmail-provision",...(projectId?{projectId}:{}),quote_id:agentMailQuote.quoteId},true);
      setAgentMailQuote(null);
      await loadAgentMail();
    }catch(error){setAgentMailError(error instanceof Error?error.message:"Unable to provision a managed inbox");}
    finally{setAgentMailProvisionBusy(false);}
  };

  // Public channels can be attached to a project; management still follows the business
  // owner/admin role rather than project membership alone.
  React.useEffect(() => {
    let cancelled = false;
    if (!isChildSpace) { setCanManage(false); return; }
    listMySpaces(product.space_id, session)
      .then((list) => list.find((b) => b.id === spaceId) ?? null)
      .then((b) => { if (!cancelled) setCanManage(canManageSpaceSettings(true, b?.role)); })
      .catch(() => { if (!cancelled) setCanManage(false); });
    return () => { cancelled = true; };
  }, [spaceId, session, isChildSpace, projectId, product.space_id]);

  return (
    <>
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>{projectId ? "This Bot's Channels" : "Assistant's Channels"}</span>
        {canManage && !showConnect && (
          <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, padding: "2px 7px" }} onClick={() => setShowConnect(true)}>
            + Connect
          </button>
        )}
      </div>
      {channels === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : (
        // Every channel the platform supports, not only the ones already wired up — otherwise a
        // business with none sees an empty list and no sense of what it could connect. An
        // unconnected row opens the same connect flow the "+ Connect" button does.
        CHANNELS.map((meta) => {
          const link = channels.find((c) => c.channel === meta.id);
          const state = !link ? "Not connected" : link.enabled ? "Connected" : "Off";
          const connected = Boolean(link);
          return (
            <div
              className="tp-tool-row"
              key={meta.id}
              {...(!connected && canManage
                ? {
                    role: "button" as const,
                    tabIndex: 0,
                    onClick: () => setShowConnect(true),
                    style: { cursor: "pointer" },
                    title: `Connect ${meta.name}`,
                  }
                : {})}
            >
              <div className="tp-tool-name">{meta.name}</div>
              <div className="tp-tool-badge" style={connected && link?.enabled ? undefined : { color: "var(--text3)" }}>
                {state}
              </div>
            </div>
          );
        })
      )}
      {showConnect && (
        <div style={{ padding: "8px 10px" }}>
          <div className="tp-section" style={{marginTop:8}}>AgentMail inbox</div>
          {agentMailLoadError&&<div role="alert" style={{fontSize:11,color:"var(--danger,#b42318)"}}>Connection status unavailable: {agentMailLoadError}</div>}
          {agentMail?.lastProvisioningFailure&&<div role="alert" style={{fontSize:11,color:"var(--danger,#b42318)"}}>Last managed inbox setup failed ({agentMail.lastProvisioningFailure.errorCode??"unknown error"}). Try again or connect your own inbox.</div>}
          {(agentMail?.connections??[]).map(connection=><div className="tp-tool-row" key={connection.id}><div className="tp-tool-name">{connection.address}<small style={{display:"block",color:"var(--text3)"}}>{connection.mode==="user_connected"?"Your AgentMail account":"Naelao managed"} · {connection.receivedMessages+connection.sentMessages} messages · {connection.activity30d} in 30 days</small></div><div className="tp-tool-badge">{connection.status}</div></div>)}
          {canManage&&<div style={{display:"grid",gap:7,padding:"8px 2px 12px"}}>
            <button type="button" className="btn btn-primary btn-sm" disabled={agentMailProvisionBusy||agentMailBusy} onClick={()=>void quoteAgentMail()}>{agentMailProvisionBusy?"Getting quote…":"Get managed inbox quote"}</button>
            {agentMailQuote&&<div role="group" aria-label="Managed AgentMail quote" style={{display:"grid",gap:5,fontSize:11,color:"var(--text2,#444)"}}>
              <div>Exact price: {agentMailQuote.credits.toLocaleString()} Naelao credits ({agentMailQuote.priceVersion}) in {agentMailQuote.region.toUpperCase()}. Maximum reservation: {agentMailQuote.maxCreditsPerOperation.toLocaleString()} credits.</div>
              <div>{agentMailQuote.autoRenewAvailable
                ? `Scheduled renewal: ${agentMailQuote.renewalCredits!.toLocaleString()} credits (${agentMailQuote.renewalPriceVersion}); maximum ${agentMailQuote.renewalMaxCreditsPerOperation!.toLocaleString()} credits, within a ${agentMailQuote.maxCreditsPerPeriod.toLocaleString()} credit 30 day mandate.`
                : "No exact renewal price is active. This mailbox will not auto-renew and will enter retirement review at the paid-period boundary."}</div>
              <div>This quote uses this Space's organization credit quota and expires {new Date(agentMailQuote.expiresAt).toLocaleString()}.</div>
              <div style={{display:"flex",gap:6}}>
                <button type="button" className="btn btn-primary btn-sm" disabled={agentMailProvisionBusy||Date.parse(agentMailQuote.expiresAt)<=Date.now()} onClick={()=>void provisionAgentMail()}>{agentMailProvisionBusy?"Provisioning…":"Confirm and provision"}</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={agentMailProvisionBusy} onClick={()=>setAgentMailQuote(null)}>Cancel quote</button>
              </div>
            </div>}
            <div style={{fontSize:10,color:"var(--text3)"}}>Provisioning requires a current exact quote and separate confirmation. A managed inbox is charged after successful provisioning. If you connect your own AgentMail inbox, Naelao does not charge the inbox rental.</div>
            <div style={{fontSize:11,color:"var(--text3)"}}>Connect an AgentMail inbox with an inbox scoped API key. The key is encrypted for this assistant and never shown to its tools.</div>
            <input aria-label="AgentMail inbox ID" placeholder="AgentMail inbox ID" value={agentMailInbox} onChange={event=>setAgentMailInbox(event.target.value)} />
            <input aria-label="AgentMail scoped API key" placeholder="Inbox scoped API key" type="password" autoComplete="off" value={agentMailKey} onChange={event=>setAgentMailKey(event.target.value)} />
            {agentMailError&&<div role="alert" style={{fontSize:11,color:"var(--danger,#b42318)"}}>{agentMailError}</div>}
            <button type="button" className="btn btn-primary btn-sm" disabled={agentMailBusy||!agentMailInbox.trim()||!agentMailKey.trim()} onClick={()=>void connectAgentMail()}>{agentMailBusy?"Connecting…":"Connect AgentMail inbox"}</button>
            <div style={{fontSize:10,color:"var(--text3)"}}>Using your AgentMail account does not add a Naelao inbox rental charge.</div>
          </div>}
          <ChannelConnect
            spaceId={spaceId}
            session={session}
            projectId={projectId ?? null}
            channels={channels ?? []}
            canManage={canManage}
            onChanged={load}
          />
        </div>
      )}
    </>
  );
}

const LOCAL_GRANT_TYPES = ["read", "write", "readwrite", "exec"] as const;

/** Project-only (see ALL_SIDE_PANEL_TABS): what would apply to a run in THIS project — its own
 *  scoped grants plus every space-wide one — with the ability to add a grant scoped to just this
 *  project. The business detail page owns the full, space-wide grants view; this is deliberately
 *  narrower, matching how Files/Config already scope down inside a project thread. */
function LocalMachinePanel({
  spaceId,
  session,
  projectId,
  isChildSpace,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string | null;
  isChildSpace: boolean;
}) {
  const product = useProduct();
  const [grants, setGrants] = React.useState<LocalGrant[] | null>(null);
  const [canEdit, setCanEdit] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [grantType, setGrantType] = React.useState<(typeof LOCAL_GRANT_TYPES)[number]>("read");
  const [directory, setDirectory] = React.useState("");
  const [commandsText, setCommandsText] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    listLocalGrants(spaceId, session, projectId ? { projectId } : {}).then(setGrants).catch(() => setGrants([]));
  }, [spaceId, session, projectId]);
  React.useEffect(() => { setGrants(null); load(); }, [load]);

  React.useEffect(() => {
    let cancelled = false;
    if (!isChildSpace) { setCanEdit(false); return; }
    listMySpaces(product.space_id, session)
      .then((list) => list.find((b) => b.id === spaceId) ?? null)
      .then((b) => { if (!cancelled) setCanEdit(canManageSpaceSettings(true, b?.role)); })
      .catch(() => { if (!cancelled) setCanEdit(false); });
    return () => { cancelled = true; };
  }, [spaceId, session, isChildSpace, product.space_id]);

  async function handleCreate() {
    setFormError(null);
    try {
      if (grantType === "exec") {
        const list = commandsText.split(",").map((s) => s.trim()).filter(Boolean);
        if (list.length === 0) throw new Error("List at least one command");
        setSaving(true);
        await createLocalGrant(spaceId, session, { grant_type: "exec", commands: list, ...(projectId ? { project_id: projectId } : {}) });
      } else {
        if (!directory.trim()) throw new Error("Enter a directory");
        setSaving(true);
        await createLocalGrant(spaceId, session, { grant_type: grantType, directory: directory.trim(), ...(projectId ? { project_id: projectId } : {}) });
      }
      setCreating(false);
      setDirectory("");
      setCommandsText("");
      setGrantType("read");
      load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Couldn't create grant");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(grant: LocalGrant) {
    if (confirmDeleteId !== grant.id) {
      setConfirmDeleteId(grant.id);
      setTimeout(() => setConfirmDeleteId((cur) => (cur === grant.id ? null : cur)), 4000);
      return;
    }
    setConfirmDeleteId(null);
    setBusyId(grant.id);
    try {
      await deleteLocalGrant(spaceId, grant.id, session);
      load();
    } catch {
      // Best-effort — a failed delete just leaves the row in place.
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>{projectId ? "Local Access — This Bot" : "Local Access — This Space"}</span>
        {canEdit && !creating && (
          <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, padding: "2px 7px" }} onClick={() => setCreating(true)}>
            + New
          </button>
        )}
      </div>
      <div style={{ padding: "0 10px 8px" }}>
        <div style={{ fontSize: 11, color: "var(--text3)", padding: "2px 4px 8px", lineHeight: 1.5 }}>
          What workers may read, write, or run on your connected local machine.
          {projectId ? " This bot also inherits space-wide grants." : " These grants apply across the space."} Nothing is granted until you add it.
        </div>
        {creating && (
          <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8, marginBottom: 8 }}>
            <select
              value={grantType}
              onChange={(e) => setGrantType(e.target.value as (typeof LOCAL_GRANT_TYPES)[number])}
              style={{ width: "100%", marginBottom: 6, fontSize: 12 }}
            >
              {LOCAL_GRANT_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            {grantType === "exec" ? (
              <input
                type="text"
                placeholder="npm test, git status (comma-separated)"
                value={commandsText}
                onChange={(e) => setCommandsText(e.target.value)}
                style={{ width: "100%", marginBottom: 6, fontSize: 12 }}
              />
            ) : (
              <input
                type="text"
                placeholder="/Users/you/projects/my-repo"
                value={directory}
                onChange={(e) => setDirectory(e.target.value)}
                style={{ width: "100%", marginBottom: 6, fontSize: 12 }}
              />
            )}
            {formError && <div style={{ fontSize: 11, color: "#dc2626", marginBottom: 6 }}>{formError}</div>}
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn btn-primary btn-sm" style={{ fontSize: 11 }} disabled={saving} onClick={() => void handleCreate()}>
                {saving ? "Adding…" : "Add grant"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => { setCreating(false); setFormError(null); }}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {grants === null ? (
          <div style={{ fontSize: 12, color: "var(--text3)", padding: "4px 4px" }}>Loading…</div>
        ) : grants.length === 0 && !creating ? (
          <div style={{ fontSize: 12, color: "var(--text3)", padding: "4px 4px" }}>No local access grants yet.</div>
        ) : (
          grants.map((g) => (
            <div className="cron-item" key={g.id}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)", textTransform: "capitalize" }}>{g.grant_type}</div>
                <span className="badge badge-blue" style={{ fontSize: 9 }}>
                  {g.project_id ? "This bot" : "Space-wide"}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--text3)", fontFamily: "monospace", wordBreak: "break-all" }}>
                {g.grant_type === "exec" ? g.commands.join(", ") : g.directory}
              </div>
              {canEdit && (
                <div style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    style={{ fontSize: 10.5, padding: "2px 7px" }}
                    disabled={busyId === g.id}
                    onClick={() => void handleDelete(g)}
                  >
                    {confirmDeleteId === g.id ? "Confirm delete?" : "Delete"}
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </>
  );
}

/** Worker states a person can still stop. */
const STOPPABLE_WORKER = new Set(["running", "awaiting_planner_input", "awaiting_human_input", "interrupted"]);

function WorkersPanel({
  spaceId, session, lastRunId, sessionId, agentId, projectId, projectAgentIds,
}: {
  spaceId: string; session: SessionCredentials; lastRunId: string;
  sessionId?: string | null | undefined; agentId?: string | null | undefined;
  projectId?: string | null | undefined;
  projectAgentIds?: string[] | null | undefined;
}) {
  const product = useProduct();
  const [subAgents, setSubAgents] = React.useState<SubAgentSummary[] | null>(null);
  const [workerUsage, setWorkerUsage] = React.useState<Map<string, { cost_credits: number; unpriced_event_count: number }> | null>(null);
  const [goals, setGoals] = React.useState<GoalActivity[]>([]);
  const [failed, setFailed] = React.useState(false);
  const [definitions, setDefinitions] = React.useState<AgentDefinitionSummary[] | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    setFailed(false);
    setGoals([]);
    // sessionId is what points this at the DO that actually ran the spawns — without it the
    // server answers from the space-wide assistant DO, which never saw them (the reported
    // "No sub-agents have run in this conversation" despite a real spawn). An empty
    // parent_run_id then lists this conversation's whole fan-out rather than only the latest
    // turn's, so a reload (which loses lastRunId) still shows everything.
    const refresh = () => {
      if (inFlight) return;
      inFlight = true;
      listSubAgents(spaceId, session, lastRunId, { sessionId, agentId })
      .then((s) => { if (!cancelled) { setSubAgents(s); setFailed(false); } })
      .catch((error) => {
        console.error("Failed to load worker activity", error);
        if (!cancelled) setFailed(true);
      }).finally(() => { inFlight = false; });
      if (lastRunId) listGoalActivity(spaceId, session, lastRunId, { sessionId, agentId }).then(value => { if (!cancelled) setGoals(value); }).catch(() => { if (!cancelled) setGoals([]); });
    };
    refresh();
    const interval = window.setInterval(refresh, 5000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [spaceId, session, lastRunId, sessionId, agentId]);

  React.useEffect(() => {
    if (!subAgents?.length) { setWorkerUsage(null); return; }
    let cancelled = false;
    getSubAgentUsage(spaceId, projectId ?? undefined, subAgents.map((worker) => worker.id), session)
      .then((result) => {
        if (!cancelled) setWorkerUsage(new Map(result.workers.map((worker) => [worker.worker_id,
          { cost_credits: worker.cost_credits, unpriced_event_count: worker.unpriced_event_count }])));
      })
      .catch(() => { if (!cancelled) setWorkerUsage(null); });
    return () => { cancelled = true; };
  }, [spaceId, projectId, session, subAgents]);

  React.useEffect(() => {
    let cancelled = false;
    listAgentDefinitions(spaceId, session).then((defs) => {
      if (!cancelled) setDefinitions(defs);
    }).catch(() => { if (!cancelled) setDefinitions([]); });
    return () => { cancelled = true; };
  }, [spaceId, session]);

  const projectIds = React.useMemo(() => new Set(projectAgentIds ?? []), [projectAgentIds]);
  const configuredWorkers = (definitions ?? []).filter((definition) => {
    if (!projectId || projectIds.size === 0) return true;
    const shortId = definition.id.includes(":") ? definition.id.slice(definition.id.indexOf(":") + 1) : definition.id;
    return projectIds.has(definition.id) || projectIds.has(shortId);
  });
  const installed = React.useMemo(() => {
    const rows = configuredWorkers.map((definition) => ({ id: definition.id, name: definition.name ?? definition.id }));
    // The projects worker is a capability-isolated platform worker rather than a user-created
    // AgentDefinition, so it never appears in listAgentDefinitions. It is still installed on the
    // Space Assistant and must be visible alongside directory-installed specialists.
    if (!projectId && !rows.some((worker) => worker.id === "project_manager_worker")) {
      rows.unshift({ id: "project_manager_worker", name: "Bots worker" });
    }
    return rows;
  }, [configuredWorkers, projectId]);
  return (
    <>
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>Workers</span>
        <Link href={`/p/${product.slug}/agents`} className="tp-header-btn" aria-label="Manage workers" title="Manage workers">↗</Link>
      </div>
      {failed ? (
        // Never report "none" for a request that failed — telling someone no agent ran when the
        // list merely didn't load is the kind of wrong answer that gets acted on.
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>
          Couldn&apos;t load sub-agent activity.
        </div>
      ) : subAgents === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : subAgents.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>
          No workers have run in this conversation.
        </div>
      ) : (
        <div style={{ padding: "0 10px 8px" }}>
          {subAgents.map((sa) => (
            <details className="sub-agent-item" key={sa.id}>
              <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", alignItems: "center", gap: 8 }}>
              <div className="ws-dot" style={sa.status === "completed" || sa.status === "done" ? { background: "#22c55e", animation: "none" } : undefined} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)" }}>{sa.goal}</div>
                <div style={{ fontSize: 11, color: "var(--text3)" }}>{workerActivityLabel(sa.status)}{sa.progress_note ? ` · ${sa.progress_note}` : ""}</div>
              </div>
              </summary>
              <div style={{ margin: "7px 0 0 26px", fontSize: 11, color: "var(--text3)", lineHeight: 1.5 }}>
                <div>{workerActivityLabel(sa.status)}.</div>
                {STOPPABLE_WORKER.has(sa.status) && <button type="button" className="tp-header-btn" aria-label={`Stop worker: ${sa.goal}`} style={{ marginTop: 4 }}
                  onClick={() => void stopSubAgent(spaceId, session, sa.id, { sessionId, agentId })
                    .then(() => setSubAgents((current) => current?.map((worker) => worker.id === sa.id ? { ...worker, status: "terminated" as typeof worker.status } : worker) ?? current))
                    .catch((error) => console.error("Failed to stop worker", error))}>Stop</button>}
                {sa.status === "running" && <WorkerSteerForm goal={sa.goal} onSend={(message) => steerSubAgent(spaceId, session, sa.id, message, { sessionId, agentId })} />}
                {sa.progress_note && <div style={{ marginTop: 3 }}>{sa.progress_note}</div>}
                {sa.error && <div style={{ marginTop: 5, color: "#dc2626" }}>Error: {sa.error}</div>}
                {sa.result && <WorkerResultView result={sa.result} maxOutput={8_000} resolution={{ spaceId, session, sessionId, agentId, projectId, workerId: sa.id }} />}
                {(sa.tokens_used !== undefined || sa.budget_tokens !== undefined) && <div data-technical-detail="model_routing" style={{ marginTop: 3 }}>
                  {sa.tokens_used?.toLocaleString() ?? "0"} model tokens{sa.budget_tokens !== undefined ? ` of ${sa.budget_tokens.toLocaleString()} allocated` : ""}
                </div>}
                {workerUsage && <div data-technical-detail="billing" style={{ marginTop: 3 }}>
                  {workerUsage.has(sa.id)
                    ? `${workerUsage.get(sa.id)!.cost_credits.toLocaleString()} internal credits${workerUsage.get(sa.id)!.unpriced_event_count ? ` · ${workerUsage.get(sa.id)!.unpriced_event_count} unpriced events` : ""}`
                    : "Usage receipt pending or unavailable"}
                </div>}
                {sa.workspace_branch && <div data-technical-detail="identifiers" style={{ marginTop: 3, fontFamily: "var(--font-mono, monospace)", fontSize: 10 }}>
                  Workspace branch: {sa.workspace_branch} (logical branch; runtime isolation is not implied)
                </div>}
                {sa.attempt !== undefined && <div data-technical-detail="identifiers" style={{ marginTop: 3 }}>Attempt {sa.attempt}</div>}
                <div data-technical-detail="recovery" style={{ marginTop: 5 }}>
                  {sa.checkpoint_updated_at
                    ? `Saved worker progress checkpoint · ${new Date(sa.checkpoint_updated_at).toLocaleString()}`
                    : "No saved worker progress checkpoint yet"}
                  <div>Resume uses saved progress and the current authorized workspace; unsaved process memory is not restored.</div>
                </div>
                <div data-technical-detail="identifiers" style={{ marginTop: 3, fontFamily: "var(--font-mono, monospace)", fontSize: 10 }}>Run {sa.id.slice(0, 8)}</div>
              </div>
            </details>
          ))}
          {workerUsage && <div style={{ margin: "4px 4px 0 26px", fontSize: 10, color: "var(--text3)" }}>Internal credits only; provider invoices may differ.</div>}
        </div>
      )}
      {goals.map(goal => (
        <details key={goal.id} style={{ margin: "0 12px 10px", fontSize: 11, color: "var(--text2)" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Task coordination ({goal.tasks.length} tasks)</summary>
          {goal.routing && <div role="status" style={{ color: "var(--text3)", paddingTop: 4 }}>Selected topology: {goal.routing.mode.replaceAll("_", " ")} · concurrency {goal.routing.selectedConcurrency} of host limit {goal.routing.hostConcurrencyCeiling}{goal.routing.adjustmentReason ? ` · adaptive ${goal.routing.adjustmentReason.replaceAll("_", " ")}` : ""}</div>}
          {goal.routing?.adjustments?.length ? <div style={{ color: "var(--text3)", paddingTop: 3 }}>Concurrency history: {goal.routing.adjustments.map((adjustment, index) => {
            const change = adjustment.fromConcurrency === null ? `started at ${adjustment.toConcurrency}` : `${adjustment.fromConcurrency} → ${adjustment.toConcurrency}`;
            const taskTitle = adjustment.taskId ? goal.tasks.find(task => task.id === adjustment.taskId)?.title ?? adjustment.taskId : undefined;
            const evidence = taskTitle ? ` after ${taskTitle} (${adjustment.taskOutcome ?? "task outcome unavailable"}; verification ${adjustment.verificationOutcome ?? "unavailable"})` : "";
            return `${index + 1}. ${new Date(adjustment.at).toLocaleTimeString()} · ${change} · ${adjustment.reason.replaceAll("_", " ")}${evidence}`;
          }).join("; ")}</div> : null}
          {goal.tasks.map(task => <div key={task.id} style={{ padding: "4px 0" }}>
            <strong>{task.title}</strong> · {workerActivityLabel(task.status)}
            {(task.assigned_role || task.budget_tokens !== undefined) && <div>Worker plan: {task.assigned_role ? `${task.assigned_role.slice(0, 80)} role` : "worker"}{task.budget_tokens !== undefined ? ` · up to ${task.budget_tokens.toLocaleString()} output tokens` : ""}{task.runtime_capability ? ` · ${task.runtime_capability.slice(0, 64)} runtime recommendation` : ""}</div>}
            {task.redundancy_group && <div>Alternative investigation group: {task.redundancy_group}</div>}
            {task.cancellation && <div role="status">{goalCancellationLabel(task.cancellation.status)}. {task.cancellation.effects === "unknown" ? "Effects may already have committed; cancellation does not reverse them." : "No worker dispatch was recorded."}{task.cancellation.reason ? ` ${task.cancellation.reason}` : ""}{task.late_result_available ? " A late worker result was retained." : ""}</div>}
            {task.acceptance_criteria?.length ? <div>Acceptance: {task.acceptance_criteria.map(item => item.slice(0, 240)).join(" · ")}</div> : null}
            {task.decision_review_reason
              ? <GoalDecisionHoldNotice reason={task.decision_review_reason} decisionRefs={task.decision_refs} projectId={projectId} productSlug={product.slug} />
              : task.decision_refs?.length ? <div>Project decisions: {task.decision_refs.map(ref => `${ref.id.slice(0, 48)} · revision ${ref.revision}`).join("; ")}</div> : null}
            {task.workerId && <div data-technical-detail="billing">{workerUsage?.has(task.workerId)
              ? `${workerUsage.get(task.workerId)!.cost_credits.toLocaleString()} internal credits${workerUsage.get(task.workerId)!.unpriced_event_count ? ` · ${workerUsage.get(task.workerId)!.unpriced_event_count} unpriced events` : ""}`
              : "Internal-credit usage pending or unavailable"}</div>}
            {task.dispatch && <div>Worker dispatch: {task.dispatch.status.replaceAll("_", " ")}{task.dispatch.attempt ? ` · attempt ${task.dispatch.attempt}` : ""}</div>}
            <div>Verification: {task.verification?.outcome ?? (goal.verificationRequired ? "pending" : "not required")}{task.verification?.reason ? ` · ${task.verification.reason}` : ""}</div>
            {task.workspaceLineage && <GoalWorkspaceLineageView lineage={task.workspaceLineage} />}
            {task.dependencies.length > 0 && <div>Depends on: {task.dependencies.join(", ")}</div>}
            {goal.fixers[task.id] && <div>Fixer: {workerActivityLabel(goal.fixers[task.id]!.status)}</div>}
          </div>)}
          {goal.escalations.map(item => <div key={item.taskId} style={{ color: "#dc2626" }}>{item.taskId}: {item.nextAction.replaceAll("_", " ")}</div>)}
          {goal.messages.length > 0 && <details><summary>Worker messages ({goal.messages.length})</summary>{goal.messages.map(message => {
            const replyTarget = message.replyTo ? goal.messages.find(candidate => candidate.id === message.replyTo) : undefined;
            return <div key={`${message.sender}:${message.id}`} style={{ marginTop: 5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              <strong>{message.kind}</strong>: {message.text}
              {message.replyTo && <div style={{ color: "var(--text3)", fontSize: 10 }}>↳ Reply to {replyTarget ? `${replyTarget.kind}: ${replyTarget.text.slice(0, 160)}` : message.replyTo}</div>}
            </div>;
          })}</details>}
        </details>
      ))}
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
        <span>{projectId ? "Bot workers" : "Installed workers"}</span>
        <span style={{ fontSize: 10, color: "var(--text3)" }}>{installed.length}</span>
      </div>
      <div style={{ padding: "0 14px 10px", display: "grid", gap: 6 }}>
        {installed.length === 0 ? <div style={{ fontSize: 11, color: "var(--text3)" }}>No workers installed yet.</div> : installed.map((definition) => (
          <div key={definition.id} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11.5 }}>
            <span className="ws-dot" style={{ background: "#22c55e", animation: "none" }} />
            <span style={{ color: "var(--text2)", flex: 1 }}>{definition.name}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// Phase 5: click-to-open/preview, reusing the exact iframe(.html)/pre(text) pattern already
// proven working in ProjectKindPanel.tsx's WorkspaceFilesPanel — same behavior, adapted to this
// panel's compact tp-* styling rather than settings-block/settings-row. Project-scoped reads go
// through readWorkspaceFile (pre-existing); the space-wide assistant workspace now has a matching
// per-file read route too (previously list-only — see the new /assistant/files/* backend route).
// Step 6: build a nested directory tree from flat workspace paths (split on "/").
type FileTreeNode = { name: string; path: string; size?: number; children?: Record<string, FileTreeNode> };
function buildFileTree(files: WorkspaceFile[]): Record<string, FileTreeNode> {
  const root: Record<string, FileTreeNode> = {};
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      acc = acc ? `${acc}/${part}` : part;
      const isFile = i === parts.length - 1;
      if (!level[part]) level[part] = { name: part, path: acc, ...(isFile ? { size: f.size } : { children: {} }) };
      if (!isFile) level = level[part]!.children!;
    }
  }
  return root;
}

function FileTreeView({
  nodes, depth, collapsed, toggleDir, openFile, opening,
}: {
  nodes: Record<string, FileTreeNode>;
  depth: number;
  collapsed: Set<string>;
  toggleDir: (path: string) => void;
  openFile: (path: string) => void;
  opening: string | null;
}) {
  // Directories first, then files, each alphabetical.
  const entries = Object.values(nodes).sort((a, b) => {
    const ad = a.children ? 0 : 1;
    const bd = b.children ? 0 : 1;
    return ad - bd || a.name.localeCompare(b.name);
  });
  return (
    <>
      {entries.map((n) => {
        const isDir = !!n.children;
        const isOpen = !collapsed.has(n.path);
        return (
          <div key={n.path}>
            <div
              onClick={() => (isDir ? toggleDir(n.path) : openFile(n.path))}
              style={{ display: "flex", alignItems: "center", gap: 5, padding: "3px 6px", paddingLeft: 6 + depth * 12, fontSize: 11.5, cursor: "pointer", color: "var(--text2)" }}
            >
              {isDir ? (
                <span style={{ color: "var(--text3)", width: 10, display: "inline-block" }}>{isOpen ? "▾" : "▸"}</span>
              ) : (
                <span style={{ width: 10, display: "inline-block" }} />
              )}
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {isDir ? "📁 " : "📄 "}{n.name}
              </span>
              {!isDir && <span style={{ color: "var(--text3)", fontSize: 9.5 }}>{opening === n.path ? "…" : formatBytes(n.size ?? 0)}</span>}
            </div>
            {isDir && isOpen && n.children && (
              <FileTreeView nodes={n.children} depth={depth + 1} collapsed={collapsed} toggleDir={toggleDir} openFile={openFile} opening={opening} />
            )}
          </div>
        );
      })}
    </>
  );
}

function FilesPanel({ spaceId, projectId, session }: { spaceId: string; projectId?: string | null | undefined; session: SessionCredentials }) {
  const [files, setFiles] = React.useState<WorkspaceFile[] | null>(null);
  const [open, setOpen] = React.useState<WorkspaceFileContent | null>(null);
  const [opening, setOpening] = React.useState<string | null>(null);
  const [view, setView] = React.useState<"list" | "grid" | "tree">("list");
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  React.useEffect(() => {
    let cancelled = false;
    setOpen(null);
    const load = projectId ? listWorkspaceFiles(spaceId, projectId, session) : listAssistantFiles(spaceId, session);
    load.then((f) => { if (!cancelled) setFiles(f); }).catch(() => { if (!cancelled) setFiles([]); });
    return () => { cancelled = true; };
  }, [spaceId, projectId, session]);

  async function openFile(path: string) {
    setOpening(path);
    try {
      const result = projectId
        ? await readWorkspaceFile(spaceId, projectId, path, session)
        : await readAssistantFile(spaceId, path, session);
      setOpen(result);
    } catch {
      setOpen({ path, content: "(could not read file)" });
    } finally {
      setOpening(null);
    }
  }

  return (
    <>
      <div className="tp-section" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>{projectId ? "Bot Workspace" : "Workspace"}</span>
        {/* Step 6: switch between list, grid, and collapsible tree views. */}
        <span style={{ display: "flex", gap: 2 }}>
          {(["list", "grid", "tree"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              title={`${v} view`}
              style={{
                border: "none", background: view === v ? "var(--surface3, #e8e6e0)" : "transparent",
                color: view === v ? "var(--text1)" : "var(--text3)", cursor: "pointer",
                fontSize: 12, padding: "2px 5px", borderRadius: 4, lineHeight: 1,
              }}
            >
              {v === "list" ? "☰" : v === "grid" ? "▦" : "🌲"}
            </button>
          ))}
        </span>
      </div>
      {files === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : files.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>No files yet.</div>
      ) : view === "grid" ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))", gap: 6, padding: "4px 14px" }}>
          {files.map((f) => {
            const name = f.path.split("/").pop() ?? f.path;
            return (
              <button
                key={f.path}
                type="button"
                onClick={() => openFile(f.path)}
                title={f.path}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, padding: "8px 4px", border: "1px solid var(--border)", borderRadius: 8, background: "transparent", cursor: "pointer", fontSize: 10.5, color: "var(--text2)" }}
              >
                <span style={{ fontSize: 20 }}>📄</span>
                <span style={{ width: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "center" }}>{name}</span>
                <span style={{ color: "var(--text3)", fontSize: 9 }}>{opening === f.path ? "…" : formatBytes(f.size)}</span>
              </button>
            );
          })}
        </div>
      ) : view === "tree" ? (
        <div style={{ padding: "2px 8px 4px" }}>
          <FileTreeView
            nodes={buildFileTree(files)}
            depth={0}
            collapsed={collapsed}
            toggleDir={(p) => setCollapsed((prev) => { const next = new Set(prev); if (next.has(p)) next.delete(p); else next.add(p); return next; })}
            openFile={openFile}
            opening={opening}
          />
        </div>
      ) : (
        files.map((f) => (
          <div
            key={f.path}
            onClick={() => openFile(f.path)}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 14px", fontSize: 11.5, cursor: "pointer" }}
          >
            <span style={{ color: "var(--text2)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.path}</span>
            <span style={{ color: "var(--text3)", fontSize: 10 }}>{opening === f.path ? "…" : formatBytes(f.size)}</span>
          </div>
        ))
      )}
      {open && (
        <div style={{ margin: "8px 14px", padding: 10, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <strong style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{open.path}</strong>
            <button
              type="button"
              onClick={() => setOpen(null)}
              style={{ border: "none", background: "none", color: "var(--text3)", cursor: "pointer", fontSize: 11 }}
            >
              Close
            </button>
          </div>
          {/* Step 4: multi-format viewer (PDF, images, Word/Excel, text/html/markdown/csv).
              AVOS plan step 6: this panel is always rendered alongside Chat.tsx, so click-to-
              inspect on an HTML file is safe to turn on — see HtmlPreviewFrame's own header. */}
          <FileViewer file={open} interactive />
        </div>
      )}
    </>
  );
}

// Phase 5: agent-authored deliverables — a finished thing meant to be SHOWN (a rendered page, a
// report), distinct from FilesPanel above (the agent's own scratch workspace). Same open/preview
// pattern (iframe for .html, pre for text) plus a Delete affordance the read-only Files tab
// doesn't have, since an artifact is something the person is actively managing, not just browsing.
function ArtifactsPanel({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const [items, setItems] = React.useState<ArtifactSummary[] | null>(null);
  const [nextCursor, setNextCursor] = React.useState<string | undefined>();
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [open, setOpen] = React.useState<ArtifactContent | null>(null);
  const [opening, setOpening] = React.useState<string | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setOpen(null);
    listArtifactsPage(spaceId, session).then((page) => {
      if (!cancelled) { setItems(page.data); setNextCursor(page.next_cursor); }
    }).catch(() => { if (!cancelled) { setItems([]); setNextCursor(undefined); } });
    return () => { cancelled = true; };
  }, [spaceId, session]);

  function load() {
    listArtifactsPage(spaceId, session).then((page) => { setItems(page.data); setNextCursor(page.next_cursor); })
      .catch(() => { setItems([]); setNextCursor(undefined); });
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listArtifactsPage(spaceId, session, { cursor: nextCursor });
      setItems((current) => [...(current ?? []), ...page.data]);
      setNextCursor(page.next_cursor);
    } catch {
      // Keep the continuation cursor so the person can retry.
    } finally {
      setLoadingMore(false);
    }
  }

  async function openArtifact(id: string) {
    setOpening(id);
    try {
      setOpen(await getArtifact(spaceId, id, session));
    } catch {
      setOpen(null);
    } finally {
      setOpening(null);
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      await deleteArtifact(spaceId, id, session);
      if (open?.artifact_id === id) setOpen(null);
      load();
    } catch {
      /* stays actionable — the list just won't have shrunk */
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <>
      <div className="tp-section">Artifacts</div>
      {items === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : items.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>
          None yet — a finished deliverable your agent publishes (a report, a rendered page) will show up here.
        </div>
      ) : (
        items.map((a) => (
          <div key={a.artifact_id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 14px", fontSize: 11.5 }}>
            <span
              onClick={() => openArtifact(a.artifact_id)}
              style={{ color: "var(--text2)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" }}
            >
              {opening === a.artifact_id ? "…" : a.filename}
            </span>
            <span style={{ color: "var(--text3)", fontSize: 10 }}>{formatBytes(a.size)}</span>
            <button
              type="button"
              onClick={() => handleDelete(a.artifact_id)}
              disabled={deletingId === a.artifact_id}
              style={{ border: "none", background: "none", color: "var(--text3)", cursor: "pointer", fontSize: 11, padding: 0 }}
              title="Delete this artifact"
            >
              {deletingId === a.artifact_id ? "…" : "✕"}
            </button>
          </div>
        ))
      )}
      {nextCursor && (
        <button type="button" onClick={loadMore} disabled={loadingMore} style={{ margin: "6px 14px", fontSize: 11 }}>
          {loadingMore ? "Loading…" : "Load more artifacts"}
        </button>
      )}
      {open && (
        <div style={{ margin: "8px 14px", padding: 10, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface2)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <strong style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{open.filename}</strong>
            <button
              type="button"
              onClick={() => setOpen(null)}
              style={{ border: "none", background: "none", color: "var(--text3)", cursor: "pointer", fontSize: 11 }}
            >
              Close
            </button>
          </div>
          {open.too_large ? (
            <p style={{ color: "var(--text3)", fontSize: 11.5, margin: 0 }}>Too large to preview inline.</p>
          ) : open.binary ? (
            <p style={{ color: "var(--text3)", fontSize: 11.5, margin: 0 }}>Binary content ({open.content_type}) — preview isn't supported here yet.</p>
          ) : open.content_type === "text/html" ? (
            // AVOS plan step 6 — this panel is always rendered alongside Chat.tsx (it's one of the
            // side-panel tabs), so its own "message" listener is guaranteed mounted; click-to-
            // inspect is safe to turn on here (see HtmlPreviewFrame's own header for the sandbox
            // reasoning).
            <HtmlPreviewFrame html={open.content ?? ""} title={open.filename} interactive />
          ) : (
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 11, maxHeight: 260, overflow: "auto", margin: 0 }}>{open.content ?? ""}</pre>
          )}
        </div>
      )}
    </>
  );
}

function SkillsPanel({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId?: string | null | undefined }) {
  const [caps, setCaps] = React.useState<AssistantCapabilities | null>(null);
  const [showAllPrebuilts, setShowAllPrebuilts] = React.useState(false);
  const [directoryOpen, setDirectoryOpen] = React.useState(false);
  const [portalRoot, setPortalRoot] = React.useState<HTMLElement | null>(null);
  // The shared, fleet-learned template library — what OTHER spaces on the same template have
  // already proven out, browsable and addable one skill at a time. undefined = still loading;
  // null = genuinely nothing to show (no template, or the directory itself failed to load —
  // dirFailed distinguishes those two so a load failure never silently reads as "nothing here").
  const [dir, setDir] = React.useState<{ template_id: string; skills: DirectorySkill[] } | null | undefined>(undefined);
  const [dirFailed, setDirFailed] = React.useState(false);
  const [addingName, setAddingName] = React.useState<string | null>(null);
  const [skillNotice, setSkillNotice] = React.useState<string | null>(null);
  React.useEffect(() => { setPortalRoot(document.body); }, []);
  React.useEffect(() => { setPortalRoot(document.body); }, []);

  const loadDirectory = React.useCallback(() => {
    getSkillsDirectory(spaceId, session)
      .then((d) => { setDir(d); setDirFailed(false); })
      .catch(() => { setDir(null); setDirFailed(true); });
  }, [spaceId, session]);

  React.useEffect(() => {
    let cancelled = false;
    getAssistantCapabilities(spaceId, session, projectId ?? undefined).then((c) => { if (!cancelled) setCaps(c); }).catch(() => { if (!cancelled) setCaps({ prebuilts: [], skills: [], prebuilt_count: 0, skill_count: 0 }); });
    return () => { cancelled = true; };
  }, [spaceId, session, projectId]);

  React.useEffect(() => { loadDirectory(); }, [loadDirectory]);

  async function addSkill(name: string) {
    setAddingName(name);
    try {
      await inheritSkills(spaceId, session, [name]);
      loadDirectory(); // reflects the new installed:true badge
      getAssistantCapabilities(spaceId, session, projectId ?? undefined).then(setCaps).catch(() => {}); // learned-skill count too
    } catch {
      // Best-effort — the directory reload above will show the real (unchanged) installed state.
    } finally {
      setAddingName(null);
    }
  }

  async function importFile(file: File) {
    setSkillNotice(null);
    try {
      const { name } = await importSkill(spaceId, await file.text(), session);
      setSkillNotice(`Added ${name}.`);
      setCaps(await getAssistantCapabilities(spaceId, session, projectId ?? undefined));
    } catch (err) {
      setSkillNotice(err instanceof Error ? err.message : "Could not add that skill.");
    }
  }

  async function downloadSkill(name: string) {
    setSkillNotice(null);
    try {
      const { markdown } = await exportSkill(spaceId, name, session);
      const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name}.SKILL.md`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setSkillNotice(err instanceof Error ? err.message : "Could not export that skill.");
    }
  }

  if (!caps) return <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>;
  const prebuilts = showAllPrebuilts ? caps.prebuilts : caps.prebuilts.slice(0, 6);
  const notInstalled = dir?.skills.filter((s) => !s.installed) ?? [];

  return (
    <>
      <div className="tp-section">Learned Skills ({caps.skill_count})</div>
      {caps.skills.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>
          None yet — these are written by the assistant itself as it works and build up with use.
        </div>
      ) : (
        caps.skills.map((s) => (
          <div className="tp-tool-row" key={s.name} style={{ cursor: "default" }}>
            <div className="tp-tool-name" style={{ fontFamily: "monospace", fontSize: 11.5 }}>{s.name}</div>
            <button type="button" aria-label={`Export ${s.name}`} onClick={() => void downloadSkill(s.name)} style={{ marginLeft: "auto", fontSize: 11 }}>Export</button>
          </div>
        ))
      )}
      <label style={{ display: "block", padding: "4px 14px", fontSize: 11.5, color: "var(--text3)" }}>
        Import a SKILL.md file{" "}
        <input type="file" accept=".md,text/markdown" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void importFile(file); }} />
      </label>
      {skillNotice ? <div role="status" style={{ padding: "0 14px 6px", fontSize: 11.5 }}>{skillNotice}</div> : null}
      <div className="tp-section" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><span>Skill Directory</span><button type="button" className="btn btn-primary btn-sm" onClick={() => setDirectoryOpen(true)}>+ Add skill</button></div>
      <div style={{ fontSize: 11, color: "var(--text3)", padding: "2px 14px 8px", lineHeight: 1.5 }}>{notInstalled.length} skill{notInstalled.length === 1 ? "" : "s"} available to add.</div>
      {directoryOpen && portalRoot && createPortal(
        <div role="dialog" aria-label="Skill directory" className="workspace-directory-overlay" onClick={() => setDirectoryOpen(false)}>
          <div className="workspace-directory-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="workspace-directory-heading"><div><strong>Skill directory</strong><p>Add proven skills to this space.</p></div><button type="button" className="tp-header-btn" aria-label="Close skill directory" onClick={() => setDirectoryOpen(false)}>×</button></div>
            {dir === undefined ? <p className="workspace-tab-empty">Loading directory…</p> : dirFailed ? <p className="workspace-tab-empty">Couldn&apos;t load the directory.</p> : dir === null ? <p className="workspace-tab-empty">No shared skill directory is available yet.</p> : notInstalled.length === 0 ? <p className="workspace-tab-empty">All available skills are installed.</p> : <div className="workspace-directory-grid">{notInstalled.map((skill) => <article key={skill.name} className="workspace-directory-card"><div><strong>{skill.name}</strong><p>{skill.description}</p></div><button type="button" className="btn btn-primary btn-sm" disabled={addingName === skill.name} onClick={() => void addSkill(skill.name)}>{addingName === skill.name ? "Adding…" : "Add"}</button></article>)}</div>}
          </div>
        </div>, portalRoot
      )}
      <div className="tp-section">Built-in Scripts ({caps.prebuilt_count})</div>
      {prebuilts.map((p) => (
        <div key={p.name} style={{ padding: "5px 14px" }}>
          <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)" }}>{p.name}</div>
          <div style={{ fontSize: 11, color: "var(--text3)", lineHeight: 1.5 }}>{p.description}</div>
        </div>
      ))}
      {!showAllPrebuilts && caps.prebuilts.length > 6 && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ margin: "4px 14px", fontSize: 11 }}
          onClick={() => setShowAllPrebuilts(true)}
        >
          Show all {caps.prebuilts.length}
        </button>
      )}
    </>
  );
}

function NotificationsPanel({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId?: string | null | undefined }) {
  const [items, setItems] = React.useState<AppNotification[] | null>(null);
  const [loadError, setLoadError] = React.useState(false);

  // The assistant/Home view wants ALL notifications (it oversees the whole business); a project
  // thread wants only its own agent's — that's what omitting vs. passing projectId does here.
  const load = React.useCallback(() => {
    listNotifications(spaceId, session, { limit: 30, projectId })
      .then(setItems)
      .catch(() => setLoadError(true));
  }, [spaceId, session, projectId]);
  React.useEffect(() => { load(); }, [load]);

  async function markRead(id: string) {
    setItems((prev) => (prev ? prev.map((n) => (n.id === id ? { ...n, status: "read" as const } : n)) : prev));
    try {
      await markNotificationRead(spaceId, id, session);
    } catch {
      load(); // reconcile with the real state on failure — a mis-shown "read" must not stick
    }
  }

  return (
    <>
      <div className="tp-section">{projectId ? "This Bot's Notifications" : "All Notifications"}</div>
      {loadError ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Couldn't load notifications.</div>
      ) : items === null ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : items.length === 0 ? (
        <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Nothing to see.</div>
      ) : (
        <div style={{ padding: "0 10px 8px" }}>
          {items.map((n) => (
            <div
              key={n.id}
              className="cron-item"
              style={{ opacity: n.status === "read" ? 0.55 : 1, cursor: n.status === "unread" ? "pointer" : "default" }}
              onClick={() => n.status === "unread" && void markRead(n.id)}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2, gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text)" }}>{n.title}</div>
                <span
                  className={`badge ${n.severity === "critical" ? "badge-red" : n.severity === "warning" ? "badge-amber" : "badge-blue"}`}
                  style={{ fontSize: 9, flexShrink: 0 }}
                >
                  {n.severity}
                </span>
              </div>
              <div style={{ fontSize: 11, color: "var(--text3)", lineHeight: 1.5 }}>{n.body}</div>
              <div style={{ fontSize: 10, color: "var(--text3)", marginTop: 2 }}>{new Date(n.created_at).toLocaleString()}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Assistant-view-only: the wake-up cadence — heartbeats/crons that actually did work vs failed,
 *  broken down by trigger. Reuses the already-built agent-analytics rollup (same data the
 *  Dashboard's own Analytics section renders) rather than a new endpoint. */
function HeartbeatsPanel({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const product = useProduct();
  const [data, setData] = React.useState<SpaceAnalytics | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  // Actual heartbeat/cron-wake sessions — one of the ONLY two places these are meant to surface
  // (the Sessions page's own filter tab is the other). Deliberately a SEPARATE fetch/failure state
  // from the analytics rollup above: a session-list failure shouldn't blank the stats, and vice
  // versa.
  const [sessions, setSessions] = React.useState<SessionSummary[] | null>(null);
  const [sessionsError, setSessionsError] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    getSpaceAnalytics(spaceId, session, "7d")
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setLoadError(true); });
    listSessions(spaceId, session, 20, "heartbeat")
      .then((s) => { if (!cancelled) setSessions(s); })
      .catch(() => { if (!cancelled) setSessionsError(true); });
    return () => { cancelled = true; };
  }, [spaceId, session]);

  if (loadError) return <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Couldn&apos;t load heartbeat activity.</div>;
  if (!data) return <div style={{ padding: "4px 14px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>;

  const { completed_with_work, failed } = data.heartbeats;
  const total = completed_with_work + failed;
  return (
    <>
      <div className="tp-section">Last 7 Days</div>
      <div style={{ display: "flex", gap: 8, padding: "0 14px 10px" }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text)" }}>{completed_with_work}</div>
          <div style={{ fontSize: 10.5, color: "var(--text3)" }}>did real work</div>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: failed > 0 ? "#dc2626" : "var(--text)" }}>{failed}</div>
          <div style={{ fontSize: 10.5, color: "var(--text3)" }}>failed</div>
        </div>
      </div>
      {total === 0 ? (
        <div style={{ padding: "0 14px 8px", fontSize: 12, color: "var(--text3)" }}>
          No wake-ups yet — heartbeats, connector polls, and scheduled jobs will show up here once they run.
        </div>
      ) : data.heartbeats.by_trigger.length > 0 ? (
        <>
          <div className="tp-section">Failures by Trigger</div>
          <div style={{ padding: "0 10px 8px" }}>
            {data.heartbeats.by_trigger.map((t) => (
              <div className="tp-tool-row" key={t.trigger}>
                <div className="tp-tool-name" style={{ textTransform: "capitalize" }}>{t.trigger.replace(/_/g, " ")}</div>
                <div className="tp-tool-badge" style={{ color: "#dc2626" }}>{t.failed} failed</div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div style={{ padding: "0 14px 8px", fontSize: 12, color: "var(--text3)" }}>No failures this week.</div>
      )}
      <div className="tp-section">Heartbeat Sessions</div>
      {sessionsError ? (
        <div style={{ padding: "0 14px 8px", fontSize: 12, color: "var(--text3)" }}>Couldn&apos;t load heartbeat sessions.</div>
      ) : sessions === null ? (
        <div style={{ padding: "0 14px 8px", fontSize: 12, color: "var(--text3)" }}>Loading…</div>
      ) : sessions.length === 0 ? (
        <div style={{ padding: "0 14px 8px", fontSize: 12, color: "var(--text3)" }}>
          Nothing yet — a wake-up's own conversation shows up here once one runs.
        </div>
      ) : (
        <div style={{ padding: "0 10px 8px", display: "flex", flexDirection: "column", gap: 2 }}>
          {sessions.map((s) => (
            <Link
              key={s.id}
              href={`/p/${product.slug}/sessions/${s.id}`}
              className="tp-tool-row"
              style={{ textDecoration: "none", color: "inherit" }}
            >
              <div className="tp-tool-name" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.title ?? "Untitled wake-up"}
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function AssistantSidePanelBody({
  spaceId,
  session,
  tab,
  agentId,
  projectId,
  projectAgentIds,
  lastRunId,
  sessionId,
  isChildSpace,
}: {
  spaceId: string;
  session: SessionCredentials;
  tab: SidePanelTab;
  /** A project thread's currently-selected agent, when one is explicitly bound — scopes the
   *  Config tab to that agent's own policy instead of the space-wide one. */
  agentId?: string | null | undefined;
  projectId?: string | null | undefined;
  projectAgentIds?: string[] | null | undefined;
  /** Scopes the Sub-agents tab to the run that actually produced any — empty until a first send. */
  lastRunId?: string | null | undefined;
  /** This conversation's own chat session. Required for Sub-agents to read the right DO — see
   *  SubAgentsPanel's own note. */
  sessionId?: string | null | undefined;
  isChildSpace: boolean;
}) {
  switch (tab) {
    case "config":
      return <ConfigPanel spaceId={spaceId} session={session} agentId={agentId} isChildSpace={isChildSpace} projectId={projectId} />;
    case "memory":
      return <MemoryPanel spaceId={spaceId} session={session} />;
    case "crons":
      return <CronsPanel spaceId={spaceId} session={session} projectId={projectId} isChildSpace={isChildSpace} />;
    case "channels":
      return <ChannelsPanel spaceId={spaceId} session={session} projectId={projectId} isChildSpace={isChildSpace} />;
    case "heartbeats":
      return <HeartbeatsPanel spaceId={spaceId} session={session} />;
    case "sub-agents":
      return <WorkersPanel spaceId={spaceId} session={session} lastRunId={lastRunId ?? ""} sessionId={sessionId} agentId={agentId} projectId={projectId} projectAgentIds={projectAgentIds} />;
    case "tasks":
      return <TasksPanel spaceId={spaceId} session={session} sessionId={sessionId} agentId={agentId} lastRunId={lastRunId} projectId={projectId} />;
    case "files":
      return <FilesPanel spaceId={spaceId} projectId={projectId} session={session} />;
    case "artifacts":
      return <ArtifactsPanel spaceId={spaceId} session={session} />;
    case "skills":
      return <SkillsPanel spaceId={spaceId} session={session} projectId={projectId} />;
    case "notifications":
      return <NotificationsPanel spaceId={spaceId} session={session} projectId={projectId} />;
    case "local-machine":
      return <LocalMachinePanel spaceId={spaceId} session={session} projectId={projectId ?? null} isChildSpace={isChildSpace} />;
  }
}
