"use client";

// The composer dock — the toolbar under the message input, and the panels that open above it.
//
// Replaces the previous flat row of three small dropdowns (model / connectors / upload). The
// shape is a labelled primary pill on the left, a row of icon buttons, and the member stack on
// the right; opening any of them expands a full-width panel ABOVE the input rather than a cramped
// popover, which is what makes room for the real content — the whole model list with its
// reasoning levels, every connected app with its connect action, the knowledge shelf.
//
// Everything here reads a real endpoint. Notably absent: per-member "online / last active 3
// minutes ago" status. `business-members` carries role/status/joined_at and nothing about
// presence, and SpaceDO's presence table has no end-user-reachable route, so a live dot would be
// invented — the same reason the builder dashboard reports `credits_consumed: null` rather than a
// plausible number.

import { DICTATION_AUDIO_CONSTRAINTS, MAX_DICTATION_MS, MIN_DICTATION_MS, dictationContentType, pickDictationMimeType } from "@/lib/dictation";
import * as React from "react";
import { ALLOWED_MODELS, capabilityForModel, effortOptionsForModel, nativeReasoningForEffort, speedOptions, type EffortLevel, type SpeedLevel } from "@naelao/billing-core";
import {
  getConnectorStatus,
  getConnectorMode,
  setConnectorMode,
  uploadChatFiles,
  listChatUploads,
  deleteChatUpload,
  listSpaceMembers,
  getConnectorDirectory,
  type ConnectorInfo,
  type DirectoryApp,
  type ChatUpload,
  type SpaceMember,
  type SessionCredentials,
  transcribeVoice,
} from "@/lib/api";
import { startConnectorConnect, startDirectoryConnect, submitManualConnectorKey } from "@/lib/connectorActions";
import { modelLabel } from "./ModelSelector";
import { PlanModelList } from "./PlanModelPicker";
import { useModelCatalog } from "@/lib/model-catalog";
import { userFacingErrorMessage } from "../lib/user-facing-errors";

type DockPanel = "compose" | "model" | "effort" | "agent" | "apps" | "uploads" | "tips" | "members";

/** Matches the server's own cap (workers/agents/src/index.ts's MAX_UPLOAD_FILES) — enforced
 *  again here so the UI refuses before spending a round trip on a request the server would
 *  reject anyway. */
const MAX_UPLOAD_FILES = 6;

const LEVEL_LABELS: Record<string, string> = {
  off: "Off", on: "On", light: "Light", deep: "Deep", low: "Low", medium: "Medium", high: "High", max: "Max",
};

const EFFORT_LABELS: Record<EffortLevel, string> = { low: "Low", medium: "Medium", high: "High", ultra: "Ultra" };
const SPEED_OPTIONS = speedOptions();

/** Deterministic avatar colour from an id, so the same person is the same colour every render
 *  (and across sessions) without storing anything. */
function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  // Keep white initials readable for every hue in both the member stack and member rows.
  return `hsl(${h} 52% 30%)`;
}

function initials(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9]/g, " ").trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return cleaned.slice(0, 2).toUpperCase();
}

function Icon({ path, size = 16 }: { path: string; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" strokeWidth={1.5} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" width={size} height={size}>
      <path d={path} />
    </svg>
  );
}

const ICONS = {
  spark: "M10 2.5l1.9 4.4 4.6.5-3.4 3.1.9 4.6L10 12.9l-4 2.2.9-4.6L3.5 7.4l4.6-.5z",
  plug: "M7.5 7.5l5 5M5.5 11.5l-2.2 2.2a2.3 2.3 0 103.3 3.3l2.2-2.2M14.5 8.5l2.2-2.2a2.3 2.3 0 10-3.3-3.3l-2.2 2.2",
  book: "M3.5 4.5A1.5 1.5 0 015 3h4v13H5a1.5 1.5 0 00-1.5 1.5zM16.5 4.5A1.5 1.5 0 0015 3h-4v13h4a1.5 1.5 0 011.5 1.5z",
  bulb: "M8 16h4M8.5 18h3M10 2.5a5 5 0 013 9v1.5H7V11.5a5 5 0 013-9z",
  close: "M5 5l10 10M15 5L5 15",
  check: "M4 10.5l4 4 8-9",
  chevron: "M6 8l4 4 4-4",
  compose: "M3.5 15.5V17h1.5l8.6-8.6-1.5-1.5L3.5 15.5zM15.6 6.4a.8.8 0 000-1.1l-1-1a.8.8 0 00-1.1 0l-1 1 2.1 2.1 1-1z",
  upload: "M10 13.5V3.5M6.5 7L10 3.5 13.5 7M3.5 13v2.5A1.5 1.5 0 005 17h10a1.5 1.5 0 001.5-1.5V13",
  cube: "M10 2.5l6.5 3.7v7.6L10 17.5l-6.5-3.7V6.2zM10 2.5v15M3.5 6.2l6.5 3.8 6.5-3.8",
  agent: "M10 4V2M6 4h8a2 2 0 012 2v6a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2zM7.5 8.5v1M12.5 8.5v1M8 13.5h4M3 8h1M16 8h1",
  gauge: "M10 11l3-4M3.5 15a6.5 6.5 0 1113 0M6 15a4 4 0 018 0",
  back: "M12.5 4.5L6 10l6.5 5.5",
};

export function ComposerDock({
  spaceId,
  projectId,
  sessionId,
  session,
  model,
  recentAverageCredits,
  estimatedRequestCredits,
  reasoningLevel,
  onModelChange,
  effort,
  onEffortChange,
  speed = "standard",
  onSpeedChange,
  /** Shown as the primary pill's label. The business/space name, not the product — this dock is
   *  always scoped to whatever space the conversation belongs to. */
  spaceName,
  isChildSpace,
  onNotice,
  onUseTip,
  onDictation,
  ensureSessionId,
  pendingUploads,
  onUploadsChange,
  agentOptions,
  selectedAgentId,
  onAgentChange,
  threadMode = false,
  ideas,
  trailingAction,
  children,
}: {
  spaceId: string;
  projectId?: string;
  sessionId?: string;
  session: SessionCredentials;
  model: string;
  /** Recent 30-day actual average for this model; absent when usage is private or unavailable. */
  recentAverageCredits?: number | null;
  /** Catalog-price estimate for the current text and a standard 1,000-token response. */
  estimatedRequestCredits?: number | null;
  reasoningLevel: string | null;
  /** Switching model no longer carries a reasoning level — Effort (below) is the sole source of
   *  truth for the active model's reasoning depth, re-derived automatically by the caller
   *  whenever the model changes. */
  onModelChange: (model: string) => void;
  /** Effort — the escalation-budget dial, always present (every model has at least low/medium),
   *  independent of whether the active model has any native reasoning mode of its own. Defaults
   *  to "low" upstream (Chat.tsx / modelPreference.ts), never left undefined here. */
  effort: EffortLevel;
  onEffortChange: (effort: EffortLevel) => void;
  /** Speed tier — faster tiers use pricier providers; each option shows its cost multiplier. */
  speed?: SpeedLevel;
  onSpeedChange?: (speed: SpeedLevel) => void;
  spaceName?: string | undefined;
  isChildSpace: boolean;
  onNotice?: (message: string) => void;
  /** A tip card is clickable: it drops its example straight into the composer. */
  onUseTip?: (text: string) => void;
  onDictation?: (text: string) => void;
  /** Extra icon button rendered in the bar immediately right of the mic (e.g. planner voice call). */
  trailingAction?: React.ReactNode;
  /** Mints (or reuses) the real session id an upload needs to know where in the workspace it
   *  landed — a fresh thread/Home has no session yet (lazy creation), so attaching a file before
   *  the first message still needs somewhere real to put it. */
  ensureSessionId?: () => Promise<string>;
  /** Files attached for the message not yet sent — owned by the parent (Chat.tsx) so a chip can
   *  render above the composer too, not just inside this panel. */
  pendingUploads?: ChatUpload[];
  onUploadsChange?: (uploads: ChatUpload[]) => void;
  /** Naelao Agent Templates switcher — the project thread's own bound agents, when there's more
   *  than one to pick between (Chat.tsx resolves this; empty in an assistant session or a project
   *  with only its default agent, which is when no pill/button renders at all). */
  agentOptions?: Array<{ id: string; name: string }>;
  selectedAgentId?: string | null;
  onAgentChange?: (agentId: string) => void;
  /** Compact conversation mode moves model, agent, connector, ideas, and member controls into the workspace panel. */
  threadMode?: boolean;
  /** Optional empty-thread idea chips shown only while the message composer is open. */
  ideas?: React.ReactNode;
  /** The message input itself. The dock owns the whole stack — panel above, input in the middle,
   *  toolbar below — so an open panel pushes the input down as one unit instead of overlaying it. */
  children?: React.ReactNode;
}) {
  // The composer is a toolbar until the user explicitly opens a panel. This keeps the thread
  // canvas clear while preserving one-click access to the message input.
  const [panel, setPanel] = React.useState<DockPanel | null>(null);
  const { catalog: planCatalog } = useModelCatalog(session, spaceId);
  const [connectors, setConnectors] = React.useState<ConnectorInfo[]>([]);
  const [modes, setModes] = React.useState<Record<string, "business" | "personal">>({});
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [manualKeyFor, setManualKeyFor] = React.useState<string | null>(null);
  const [manualKeyValue, setManualKeyValue] = React.useState("");
  // Uploaded-before files for the CURRENT session — distinct from `pendingUploads` (this turn's
  // not-yet-sent attachments), fetched once a real session id exists.
  const [priorUploads, setPriorUploads] = React.useState<ChatUpload[]>([]);
  const [members, setMembers] = React.useState<SpaceMember[]>([]);
  const [uploading, setUploading] = React.useState(false);
  // Searching the full provider directory from here, not just the dozen curated recommendations.
  // This panel used to render `connectors` alone, so an app we hadn't hand-added to the catalogue
  // simply did not exist as far as this UI was concerned — the same gap the Connectors page had.
  // Server-side search rather than a filter, because there are several thousand of them.
  const [appQuery, setAppQuery] = React.useState("");
  const [directory, setDirectory] = React.useState<DirectoryApp[] | null>(null);
  const [directorySearching, setDirectorySearching] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
  const [recording, setRecording] = React.useState(false);
  const [transcribing, setTranscribing] = React.useState(false);

  const toggle = (next: DockPanel) => setPanel((cur) => (cur === next ? null : next));

  React.useEffect(() => () => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  async function toggleDictation() {
    if (recording) { recorderRef.current?.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onNotice?.("Voice dictation is not supported by this browser."); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: DICTATION_AUDIO_CONSTRAINTS });
      streamRef.current = stream;
      chunksRef.current = [];
      // Record in a format this browser can really encode (Safari has no WebM) and upload it untouched.
      const mimeType = pickDictationMimeType((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      const startedAt = Date.now();
      const limitTimer = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, MAX_DICTATION_MS);
      recorder.ondataavailable = (event) => { if (event.data.size) chunksRef.current.push(event.data); };
      recorder.onerror = () => onNotice?.("Microphone recording failed.");
      recorder.onstop = async () => {
        window.clearTimeout(limitTimer);
        setRecording(false);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        const durationMs = Date.now() - startedAt;
        const blob = new Blob(chunksRef.current, { type: dictationContentType(recorder.mimeType, chunksRef.current) });
        if (!blob.size || durationMs < MIN_DICTATION_MS) return;
        setTranscribing(true);
        try {
          const result = await transcribeVoice(spaceId, blob, session, { ...(projectId ? { projectId } : {}), ...(sessionId ? { chatId: sessionId } : {}), durationMs });
          if (result.text) { onDictation?.(result.text); setPanel("compose"); }
          else onNotice?.("No speech was heard. Try again, closer to the microphone.");
        } catch (error) { onNotice?.(userFacingErrorMessage(error, undefined, "Voice transcription failed")); }
        finally { setTranscribing(false); }
      };
      recorder.start(250);
      setRecording(true);
    } catch (error) { onNotice?.(error instanceof Error ? error.message : "Microphone access was denied."); }
  }

  // Connectors and members feed the bar itself (the connected dot, the avatar stack), so they load
  // once on mount rather than only when their panel opens.
  React.useEffect(() => {
    let cancelled = false;
    getConnectorStatus(spaceId, session).then((c) => { if (!cancelled) setConnectors(c); }).catch(() => {});
    if (isChildSpace) {
      listSpaceMembers(spaceId, session).then((m) => { if (!cancelled) setMembers(m); }).catch(() => {});
    } else {
      setMembers([]);
    }
    return () => { cancelled = true; };
  }, [spaceId, session, isChildSpace]);

  React.useEffect(() => {
    if (panel !== "uploads" || !sessionId) { setPriorUploads([]); return; }
    listChatUploads(spaceId, sessionId, session, projectId).then(setPriorUploads).catch(() => {});
  }, [panel, spaceId, sessionId, projectId, session]);

  React.useEffect(() => {
    if (panel !== "apps" || !sessionId) return;
    getConnectorMode(spaceId, sessionId, session).then(setModes).catch(() => {});
  }, [panel, spaceId, sessionId, session]);

  // Debounced directory search. Fires only while the panel is open and only past two characters —
  // one letter would match most of three thousand apps, which is a slower way of showing nothing
  // useful. Anything already curated above is filtered out so the same app isn't offered twice
  // with the better path listed second.
  React.useEffect(() => {
    if (panel !== "apps") return;
    const q = appQuery.trim();
    if (q.length < 2) { setDirectory(null); return; }
    let cancelled = false;
    setDirectorySearching(true);
    const timer = setTimeout(() => {
      getConnectorDirectory(spaceId, session, { q, limit: 40 })
        .then((page) => { if (!cancelled) setDirectory(page.apps.filter((a) => !a.curated_as)); })
        .catch(() => { if (!cancelled) setDirectory([]); })
        .finally(() => { if (!cancelled) setDirectorySearching(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [panel, appQuery, spaceId, session]);

  async function handleDirectoryConnect(app: DirectoryApp) {
    setBusyId(app.id);
    try {
      await startDirectoryConnect(spaceId, session, app.id, window.location.href);
      // The browser is navigating away to the provider's own consent page; leave it busy.
    } catch (err) {
      onNotice?.(userFacingErrorMessage(err, undefined, `Failed to start connecting ${app.name}`));
      setBusyId(null);
    }
  }

  // Escape returns to the text tab; a click outside the dock does the same. Neither ever leaves
  // the dock with nothing open — see the `panel` state's own comment.
  React.useEffect(() => {
    if (panel === "compose") return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") setPanel(null); }
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setPanel(null);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDocClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDocClick);
    };
  }, [panel]);

  async function toggleConnectorMode(connectorId: string) {
    if (!sessionId) return;
    const next = modes[connectorId] === "personal" ? "business" : "personal";
    setModes((m) => ({ ...m, [connectorId]: next }));
    try {
      await setConnectorMode(spaceId, sessionId, connectorId, next, session);
    } catch {
      setModes((m) => ({ ...m, [connectorId]: next === "personal" ? "business" : "personal" }));
    }
  }

  async function handleConnect(c: ConnectorInfo) {
    setBusyId(c.id);
    try {
      const { needsManualKey } = await startConnectorConnect(spaceId, session, c, window.location.href);
      if (needsManualKey) {
        setManualKeyFor(c.id);
        setManualKeyValue("");
        setBusyId(null);
      }
    } catch {
      setBusyId(null);
    }
  }

  async function handleManualSubmit(id: string) {
    if (!manualKeyValue.trim()) return;
    setBusyId(id);
    try {
      await submitManualConnectorKey(spaceId, session, id, manualKeyValue.trim());
      setManualKeyFor(null);
      setManualKeyValue("");
      setConnectors(await getConnectorStatus(spaceId, session));
    } catch {
      /* leave the form up so it stays retryable */
    } finally {
      setBusyId(null);
    }
  }

  /** Attach files for THIS turn — read directly by the agent from the workspace, never knowledge-
   *  base ingestion (that's a separate, curated, cross-session store — see the Knowledge page).
   *  Any format, up to 6 at once; the server enforces the same limit and a per-file size cap. */
  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (chosen.length === 0) return;
    const alreadyPending = pendingUploads?.length ?? 0;
    if (alreadyPending + chosen.length > MAX_UPLOAD_FILES) {
      onNotice?.(`Attach at most ${MAX_UPLOAD_FILES} files to one message.`);
      return;
    }
    if (!ensureSessionId || !onUploadsChange) return;
    setUploading(true);
    try {
      const sid = await ensureSessionId();
      const uploaded = await uploadChatFiles(spaceId, sid, chosen, session, projectId);
      onUploadsChange([...(pendingUploads ?? []), ...uploaded]);
    } catch (err) {
      onNotice?.(userFacingErrorMessage(err, undefined, "Upload failed"));
    } finally {
      setUploading(false);
    }
  }

  async function handleDeletePriorUpload(name: string) {
    if (!sessionId) return;
    try {
      await deleteChatUpload(spaceId, sessionId, name, session, projectId);
      setPriorUploads((prev) => prev.filter((f) => f.name !== name));
    } catch (err) {
      onNotice?.(userFacingErrorMessage(err, undefined, `Couldn't remove "${name}"`));
    }
  }

  const availableApps = connectors.filter((c) => c.status === "available");
  const connectedCount = availableApps.filter((c) => c.connected).length;
  const capability = capabilityForModel(model);
  const shownMembers = members.slice(0, 3);
  const extraMembers = members.length - shownMembers.length;

  return (
    <div className="composer-dock" ref={rootRef}>
      <input ref={fileInputRef} type="file" multiple style={{ display: "none" }} onChange={handleFile} />

      {panel === "model" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Change model</span>
            <span className="dock-panel-note">{modelLabel(model)}
              {estimatedRequestCredits !== null && estimatedRequestCredits !== undefined
                ? ` · this prompt ≈ ${estimatedRequestCredits.toFixed(4)} credits (plus ~1k response tokens)` : ""}
              {recentAverageCredits !== null && recentAverageCredits !== undefined
                ? ` · recent average ≈ ${recentAverageCredits.toFixed(2)} credits/run` : ""}</span>
          </div>
          <div className="dock-panel-body">
            {planCatalog && <PlanModelList catalog={planCatalog} selectedModel={model} onSelect={onModelChange} />}
            {!planCatalog && ALLOWED_MODELS.map((m) => {
              const cap = capabilityForModel(m);
              const isActive = m === model;
              return (
                <div key={m} className={`dock-row${isActive ? " active" : ""}`}>
                  <div className="dock-row-icon"><Icon path={ICONS.spark} size={15} /></div>
                  <div className="dock-row-main">
                    <div className="dock-row-title">{modelLabel(m)}</div>
                    <div className="dock-row-desc">
                      {cap.reasoningLevels.length > 0
                        ? `Adjustable reasoning effort — ${cap.reasoningLevels.map((l) => LEVEL_LABELS[l] ?? l).join(", ")}`
                        : "No configurable reasoning mode"}
                    </div>
                  </div>
                  <div className="dock-row-action">
                    {isActive ? (
                      <span className="dock-pill on"><Icon path={ICONS.check} size={11} />Active mode</span>
                    ) : (
                      <button
                        type="button"
                        className="dock-pill"
                        onClick={() => onModelChange(m)}
                      >
                        Select
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
              <button
                type="button"
                className="dock-row"
                style={{ width: "100%", cursor: "pointer", background: "none", border: "none", font: "inherit", textAlign: "left" }}
                onClick={() => setPanel("effort")}
              >
                <div className="dock-row-icon"><Icon path={ICONS.gauge} size={15} /></div>
                <div className="dock-row-main">
                  <div className="dock-row-title">Effort &amp; speed</div>
                  <div className="dock-row-desc">How hard it thinks, and how fast (and pricey) its providers are</div>
                </div>
                <div className="dock-row-action">
                  <span className="dock-pill">{EFFORT_LABELS[effort] ?? effort}{speed !== "standard" ? ` · ${SPEED_OPTIONS.find((o) => o.level === speed)?.label ?? speed}` : ""} →</span>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {panel === "effort" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <button
              type="button"
              onClick={() => setPanel("model")}
              title="Back to models"
              style={{ background: "none", border: "none", cursor: "pointer", padding: 4, marginRight: 2, color: "var(--text2)", display: "inline-flex" }}
            >
              <Icon path={ICONS.back} size={15} />
            </button>
            <span className="dock-panel-title">{modelLabel(model)} Effort</span>
            <span className="dock-panel-note">thinking depth and speed</span>
          </div>
          <div className="dock-panel-body" style={{ padding: "4px 12px 12px" }}>
            <div style={{ display: "flex", gap: 4, marginBottom: 10 }}>
              {effortOptionsForModel(model).map((opt) => (
                <button
                  key={opt.level}
                  type="button"
                  className={`dock-pill${opt.level === effort ? " on" : ""}`}
                  style={{ flex: 1, justifyContent: "center", padding: "8px 0" }}
                  onClick={() => onEffortChange(opt.level)}
                  title={opt.badge ? `${opt.label}: about ${opt.badge} the cost of Low` : opt.label}
                >
                  {opt.label}
                  {opt.badge && <span style={{ marginLeft: 4, fontSize: 10, opacity: 0.7 }}>{opt.badge}</span>}
                </button>
              ))}
            </div>
            <p style={{ fontSize: 12, color: "var(--text3)", lineHeight: 1.5, margin: 0 }}>
              {effortOptionsForModel(model).find((o) => o.level === effort)?.description}
            </p>
            {/* Effort does two jobs at once (see effort.ts): it sets the delegation ceiling for
                EVERY model, and — only on a model that has one — it also sets that model's own
                thinking depth. Showing which of the two is in play stops "Ultra" reading as a
                promise of deeper thinking on a model that simply cannot think harder. */}
            {(() => {
              const thinking = nativeReasoningForEffort(model, effort);
              return (
                <div
                  style={{
                    marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border)",
                    display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text3)",
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                      background: thinking ? "var(--accent)" : "var(--border)",
                    }}
                  />
                  <span>
                    {thinking
                      ? <>Thinking: <strong style={{ color: "var(--text2)" }}>{thinking}</strong></>
                      : "This model has no thinking mode — Effort only changes what it may delegate to."}
                  </span>
                </div>
              );
            })()}
            {onSpeedChange && (
              <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                <div style={{ fontSize: 12, color: "var(--text2)", marginBottom: 6 }}>Speed</div>
                <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                  {SPEED_OPTIONS.map((opt) => (
                    <button
                      key={opt.level}
                      type="button"
                      className={`dock-pill${opt.level === speed ? " on" : ""}`}
                      style={{ flex: 1, justifyContent: "center", padding: "8px 0" }}
                      onClick={() => onSpeedChange(opt.level)}
                      title={opt.badge ? `${opt.label}: billed at ${opt.badge} the Standard price` : `${opt.label}: base price`}
                    >
                      {opt.label}
                      {opt.badge && <span style={{ marginLeft: 4, fontSize: 10, opacity: 0.7 }}>{opt.badge}</span>}
                    </button>
                  ))}
                </div>
                <p style={{ fontSize: 12, color: "var(--text3)", lineHeight: 1.5, margin: 0 }}>
                  {SPEED_OPTIONS.find((o) => o.level === speed)?.description}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {panel === "agent" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Workers — this project</span>
            <span className="dock-panel-note">who answers your next message</span>
          </div>
          <div className="dock-panel-body">
            {!agentOptions || agentOptions.length === 0 ? (
              <p style={{ padding: "8px 12px", fontSize: 12.5, color: "var(--text3)" }}>Loading…</p>
            ) : (
              <>
                {agentOptions?.map((a) => {
                  const isActive = a.id === selectedAgentId;
                  return (
                    <div key={a.id} className={`dock-row${isActive ? " active" : ""}`}>
                      <div className="dock-row-icon"><Icon path={ICONS.agent} size={15} /></div>
                      <div className="dock-row-main">
                        <div className="dock-row-title">{a.name}</div>
                      </div>
                      <div className="dock-row-action">
                        {isActive ? (
                          <span className="dock-pill on"><Icon path={ICONS.check} size={11} />Active</span>
                        ) : (
                          <button type="button" className="dock-pill" onClick={() => { onAgentChange?.(a.id); setPanel("compose"); }}>
                            Use this agent
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}


              </>
            )}
          </div>
        </div>
      )}

      {panel === "apps" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Connected apps</span>
            <span className="dock-panel-note">{connectedCount} of {availableApps.length} connected</span>
          </div>
          <div className="dock-panel-body">
            <div style={{ padding: "0 12px 8px" }}>
              <input
                className="form-input"
                type="text"
                placeholder="Search all apps — Airtable, Jira, Shopify…"
                value={appQuery}
                onChange={(e) => setAppQuery(e.target.value)}
                style={{ width: "100%", fontSize: 12.5 }}
              />
            </div>

            {appQuery.trim().length >= 2 && (
              <>
                {directorySearching && (
                  <div style={{ fontSize: 12.5, color: "var(--text3)", padding: "6px 12px" }}>Searching…</div>
                )}
                {!directorySearching && directory?.length === 0 && (
                  <div style={{ fontSize: 12.5, color: "var(--text3)", padding: "6px 12px" }}>
                    Nothing matching “{appQuery.trim()}”.
                  </div>
                )}
                {directory?.map((a) => (
                  <div key={a.id} className="dock-row">
                    <div className="dock-row-icon">
                      {a.logo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={a.logo} alt="" loading="lazy" style={{ width: 15, height: 15, objectFit: "contain", borderRadius: 3 }} />
                      ) : (
                        <Icon path={ICONS.plug} size={15} />
                      )}
                    </div>
                    <div className="dock-row-main">
                      <div className="dock-row-title">{a.name}</div>
                      <div className="dock-row-desc">
                        {a.description?.slice(0, 90) || `Connect through ${a.provider} — sign in, no API key`}
                      </div>
                    </div>
                    <div className="dock-row-action">
                      <button type="button" className="dock-pill" disabled={busyId === a.id} onClick={() => void handleDirectoryConnect(a)}>
                        {busyId === a.id ? "…" : "Connect"}
                      </button>
                    </div>
                  </div>
                ))}
                <div className="dock-panel-note" style={{ padding: "8px 12px 2px" }}>Recommended</div>
              </>
            )}

            {availableApps.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--text3)", padding: "6px 12px" }}>Loading…</div>
            ) : (
              availableApps.map((c) => (
                <div key={c.id} className={`dock-row${c.connected ? " active" : ""}`} style={{ flexWrap: "wrap" }}>
                  <div className="dock-row-icon">
                    {c.logo ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={c.logo} alt="" loading="lazy" style={{ width: 15, height: 15, objectFit: "contain", borderRadius: 3 }} />
                    ) : (
                      <Icon path={ICONS.plug} size={15} />
                    )}
                  </div>
                  <div className="dock-row-main">
                    <div className="dock-row-title">{c.name}</div>
                    <div className="dock-row-desc">
                      {c.connected && sessionId
                        ? `Using the ${(modes[c.id] ?? "business") === "personal" ? "personal" : "business"} account`
                        : c.summary || "Reachable by the assistant once connected"}
                    </div>
                  </div>
                  <div className="dock-row-action" style={{ display: "flex", gap: 6 }}>
                    {c.connected ? (
                      <>
                        {sessionId && (
                          <button
                            type="button"
                            className="dock-pill"
                            onClick={() => void toggleConnectorMode(c.id)}
                            title="Switch which account this conversation's tool calls use"
                          >
                            Switch account
                          </button>
                        )}
                        <span className="dock-pill on"><Icon path={ICONS.check} size={11} />Connected</span>
                      </>
                    ) : manualKeyFor !== c.id ? (
                      <button type="button" className="dock-pill" disabled={busyId === c.id} onClick={() => void handleConnect(c)}>
                        {busyId === c.id ? "…" : "Connect"}
                      </button>
                    ) : null}
                  </div>
                  {manualKeyFor === c.id && (
                    <div style={{ display: "flex", gap: 6, width: "100%", marginTop: 8 }}>
                      <input
                        className="form-input"
                        type="password"
                        placeholder={`${c.name} API key`}
                        value={manualKeyValue}
                        onChange={(e) => setManualKeyValue(e.target.value)}
                        style={{ flex: 1, fontSize: 12 }}
                      />
                      <button type="button" className="dock-pill" disabled={busyId === c.id} onClick={() => void handleManualSubmit(c.id)}>
                        Save
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {panel === "tips" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Getting a better answer</span>
            <span className="dock-panel-note">Tap one to try it</span>
          </div>
          <div className="dock-tips">
            {[
              {
                title: "Say what you want done",
                desc: "A goal beats a question — the assistant can act, not just answer.",
                example: "Set up a weekly revenue review and email me the summary.",
              },
              {
                title: "Name the specifics",
                desc: "Amounts, dates, product names and channels all narrow it down.",
                example: "Draft a launch post for the £29 starter plan, going out Friday.",
              },
              {
                title: "Say how far to go",
                desc: "Tell it whether to check with you first or just get it done.",
                example: "Draft it and show me before anything is sent.",
              },
            ].map((tip) => (
              <button
                key={tip.title}
                type="button"
                className="dock-tip"
                style={{ textAlign: "left", cursor: onUseTip ? "pointer" : "default", fontFamily: "inherit" }}
                onClick={() => {
                  onUseTip?.(tip.example);
                  // Straight into the composer — dropping text into an input the user cannot
                  // see would look like the click did nothing.
                  setPanel("compose");
                }}
              >
                <div className="dock-tip-dot" />
                <div className="dock-tip-title">{tip.title}</div>
                <div className="dock-tip-desc">{tip.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {panel === "members" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Who&apos;s in this space</span>
            <span className="dock-panel-note">{members.length} member{members.length === 1 ? "" : "s"}</span>
          </div>
          <div className="dock-panel-body">
            {members.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--text3)", padding: "6px 12px" }}>
                Just you so far. Your Space is ready for projects, tools, and work.
              </div>
            ) : (
              members.map((m) => (
                <div key={m.end_user_id} className="dock-row">
                  <div className="dock-row-icon" style={{ background: avatarColor(m.end_user_id), color: "#fff" }}>
                    {initials(m.end_user_id)}
                  </div>
                  <div className="dock-row-main">
                    <div className="dock-row-title">{m.end_user_id}</div>
                    <div className="dock-row-desc">Joined {new Date(m.joined_at).toLocaleDateString()}</div>
                  </div>
                  <div className="dock-row-action">
                    <span className="dock-pill" style={{ cursor: "default" }}>{m.role}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Uploads — add something new, or point the assistant at something already uploaded.
          The list is the same knowledge shelf the Knowledge panel reads; this view is about
          getting things IN, which is why the upload control leads. */}
      {/* Chat uploads — files for THIS conversation, read directly by the agent from the
          workspace. Not knowledge-base ingestion (that's a separate, curated, cross-session
          store — see the Knowledge page): a screenshot to build a UI from, a spreadsheet to
          summarise, any format, up to 6 at once. */}
      {panel === "uploads" && (
        <div className="dock-panel">
          <div className="dock-panel-head">
            <span className="dock-panel-title">Uploads</span>
            <span className="dock-panel-note">Any file, up to {MAX_UPLOAD_FILES} at once</span>
          </div>
          <div className="dock-panel-body">
            <div className="dock-row">
              <div className="dock-row-icon"><Icon path={ICONS.upload} /></div>
              <div className="dock-row-main">
                <div className="dock-row-title">Attach files to this message</div>
                <div className="dock-row-desc">The agent reads them directly — any format, up to 20MB each.</div>
              </div>
              <div className="dock-row-action">
                <button type="button" className="dock-pill" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
                  {uploading ? "Uploading…" : "Choose files"}
                </button>
              </div>
            </div>
            {(pendingUploads?.length ?? 0) > 0 && (
              <>
                <div className="dock-panel-sub">Attached to this message</div>
                {pendingUploads!.map((f) => (
                  <div key={f.key} className="dock-row">
                    <div className="dock-row-icon"><Icon path={ICONS.upload} size={15} /></div>
                    <div className="dock-row-main">
                      <div className="dock-row-title">{f.name}</div>
                      <div className="dock-row-desc">{Math.max(1, Math.round(f.size / 1024))} KB</div>
                    </div>
                    <div className="dock-row-action">
                      <button
                        type="button"
                        className="dock-pill"
                        onClick={() => onUploadsChange?.(pendingUploads!.filter((p) => p.key !== f.key))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {priorUploads.length > 0 && (
              <>
                <div className="dock-panel-sub">Uploaded earlier in this conversation</div>
                {priorUploads.map((f) => (
                  <div key={f.key} className="dock-row">
                    <div className="dock-row-icon"><Icon path={ICONS.upload} size={15} /></div>
                    <div className="dock-row-main">
                      <div className="dock-row-title">{f.name}</div>
                      <div className="dock-row-desc">{Math.max(1, Math.round(f.size / 1024))} KB — still readable by the agent</div>
                    </div>
                    <div className="dock-row-action">
                      <button type="button" className="dock-pill" onClick={() => void handleDeletePriorUpload(f.name)}>
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {(pendingUploads?.length ?? 0) === 0 && priorUploads.length === 0 && !uploading && (
              <p className="dock-empty">Nothing attached yet.</p>
            )}
          </div>
        </div>
      )}

      {/* The message input is a panel like any other — the dock is only a toolbar until you
          open it. It grows with what you type, up to the dock's own ceiling, then scrolls. */}
      {panel === "compose" && <>
        {ideas}
        <div className="dock-compose">{children}</div>
      </>}

      <div className={`dock-bar${threadMode ? " compact" : ""}`}>
        {/* Item 107 removed this as "redundant" (every other panel's own button already returns
           to compose on a second click, plus Escape/outside-click) — reinstated on request: on a
           phone there's no Escape key, and a tap outside the dock is an easy miss on a small
           screen, so an explicit, always-visible way back to the message input earns its place
           even though it duplicates existing affordances on desktop. */}
        <button
          type="button"
          className={`dock-primary${panel === "compose" ? " open" : ""}`}
          onClick={() => setPanel((current) => current === "compose" ? null : "compose")}
          title="Write a message"
        >
          <Icon path={ICONS.compose} />
          <span>Message</span>
        </button>

        {!threadMode && <div className="dock-sep" />}

        {!threadMode && <button type="button" className={`dock-btn${panel === "model" ? " open" : ""}`} onClick={() => toggle("model")} title={`Model: ${modelLabel(model)}`}>
          <Icon path={ICONS.cube} />
          {capability.reasoningLevels.length > 0 && reasoningLevel && <span className="dock-btn-dot" />}
        </button>}
        {/* Effort — shown as its OWN visible text ("Low" by default), not the word "Effort" —
            it's the control's live value, the same way the Model button shows the model's own
            name rather than the word "Model." Always present: even a model with no native
            reasoning mode still has a real low/medium escalation-budget distinction. */}
        {!threadMode && <button
          type="button"
          className={`dock-btn dock-btn-labeled${panel === "effort" ? " open" : ""}`}
          onClick={() => toggle("effort")}
          title={`Effort: ${EFFORT_LABELS[effort] ?? effort} — ${effortOptionsForModel(model).find((o) => o.level === effort)?.description ?? ""}`}
        >
          <Icon path={ICONS.gauge} size={14} />
          <span>{EFFORT_LABELS[effort] ?? effort}{speed !== "standard" ? ` · ${SPEED_OPTIONS.find((o) => o.level === speed)?.label ?? speed}` : ""}</span>
        </button>}
        {!threadMode && projectId && (
          <button
            type="button"
            className={`dock-btn${panel === "agent" ? " open" : ""}`}
            onClick={() => toggle("agent")}
            title={`Agent: ${agentOptions?.find((a) => a.id === selectedAgentId)?.name ?? "default"}`}
          >
            <Icon path={ICONS.agent} />
          </button>
        )}
        {!threadMode && <button type="button" className={`dock-btn${panel === "apps" ? " open" : ""}`} onClick={() => toggle("apps")} title="Connected apps">
          <Icon path={ICONS.plug} />
          {connectedCount > 0 && <span className="dock-btn-dot" />}
        </button>}

        {!threadMode && <div className="dock-sep" />}

        <button type="button" className={`dock-btn${panel === "uploads" ? " open" : ""}`} onClick={() => toggle("uploads")} title="Uploads">
          <Icon path={ICONS.upload} />
        </button>
        <button type="button" className={`dock-btn${recording ? " open" : ""}`} onClick={toggleDictation} disabled={transcribing} aria-pressed={recording} title={recording ? "Stop dictation" : transcribing ? "Transcribing…" : "Dictate message"}>
          <span aria-hidden="true">{recording ? "■" : transcribing ? "…" : "🎙"}</span>
        </button>
        {trailingAction}

        {!threadMode && <div className="dock-spacer" />}

        {!threadMode && isChildSpace && members.length > 0 && (
          <>
            <div className="dock-sep" />
            <button
              type="button"
              className={`dock-stack${panel === "members" ? " open" : ""}`}
              onClick={() => toggle("members")}
              title={`${members.length} member${members.length === 1 ? "" : "s"} in ${spaceName ?? "this space"}`}
            >
              {shownMembers.map((m) => (
                <span key={m.end_user_id} className="dock-avatar" style={{ background: avatarColor(m.end_user_id) }}>
                  {initials(m.end_user_id)}
                </span>
              ))}
              {extraMembers > 0 && <span className="dock-stack-count">+{extraMembers}</span>}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
