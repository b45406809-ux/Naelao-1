"use client";


// Assistant settings — every configuration for the space's own assistant, on one page with room
// to explain itself.
//
// Why this exists as its own page: these controls used to live in a ~320px dashboard tile
// alongside eight other tiles, where "Autonomy" was two unlabelled buttons and the four real
// approval modes were collapsed into a binary. Someone looking for "where do I change what my
// assistant is allowed to do" had no page to land on. The dashboard tile stays, but as a summary
// that links here.
//
// Everything writes through the same already-built, membership-gated routes the dashboard tile
// used (assistant-policy, model-config) — no new backend surface.
//
// Live plan rebuild (2026-12-06): laid out like the LPSettings board — a section list on the left
// and white cards of setting rows on the right (one column with scrolling section chips on phones).

import * as React from "react";
import Link from "next/link";
import "@/app/live-pages.css";
import "@/app/live-dash.css";
import { ALLOWED_MODELS, DEFAULT_WORKING_MODEL, capabilityForModel, effortOptionsForModel, isValidEffortLevel } from "@naelao/billing-core";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getAssistantPolicy,
  updateAssistantPolicy,
  updateModelConfig,
  getShellManifest,
  getAssistantCapabilities,
  listMySpaces,
  listScheduledJobs,
  listAssistantChannels,
  type AssistantPolicy,
  type AssistantCapabilities,
  type ScheduledJob,
  type ChannelLink,
  type SpaceSummary,
} from "@/lib/api";
import { modelLabel } from "@/components/ModelSelector";
import { ApprovedActionsEditor } from "@/components/ApprovedActionsEditor";
import { AskBeforeBashToggle } from "@/components/AskBeforeBashToggle";
import { ByokKeysPanel } from "@/components/ByokKeysPanel";
import { DictationSettingsPanel } from "@/components/DictationSettingsPanel";
import { ChannelConnect } from "@/components/ChannelConnect";
import { canManageSpaceSettings } from "@/lib/roles";
import { presentAutonomyPolicy } from "@naelao/agent-sdk";

/** Two plain-language defaults; the separate action list handles per-operation exceptions. */
const MODES: { id: "always_ask" | "yolo"; title: string; desc: string }[] = [
  {
    id: "always_ask",
    title: "Ask first",
    desc: "Ask before actions unless they are explicitly pre-approved below. Granted tools and budget limits still apply.",
  },
  {
    id: "yolo",
    title: "Run within limits",
    desc: "Run without an extra prompt within granted tools and configured limits. Separate approval gates still apply.",
  },
];

export default function AssistantSettingsPage() {
  const product = useProduct();
  const creds = useSessionCredentials();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();

  const [policy, setPolicy] = React.useState<AssistantPolicy | null>(null);
  const [model, setModel] = React.useState<string | null>(null);
  const [effort, setEffort] = React.useState<string | null>(null);
  const [space, setSpace] = React.useState<SpaceSummary | null>(null);
  const [capabilities, setCapabilities] = React.useState<AssistantCapabilities | null>(null);
  const [crons, setCrons] = React.useState<ScheduledJob[]>([]);
  const [channels, setChannels] = React.useState<ChannelLink[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    let cancelled = false;
    setLoading(true);
    const settle = <T,>(p: Promise<T>, set: (v: T) => void) =>
      p.then((v) => { if (!cancelled) set(v); }).catch(() => {});

    const calls = [
      settle(getAssistantPolicy(activeSpaceId, creds), setPolicy),
      settle(getShellManifest(activeSpaceId, creds), (m) => { setModel(m.model ?? null); setEffort(m.effort ?? null); }),
      settle(getAssistantCapabilities(activeSpaceId, creds), setCapabilities),
      settle(listScheduledJobs(activeSpaceId, creds), setCrons),
      settle(listAssistantChannels(activeSpaceId, creds), setChannels),
    ];
    if (isChildSpace) {
      calls.push(
        settle(listMySpaces(product.space_id, creds).then((l) => l.find((b) => b.id === activeSpaceId) ?? null), setSpace)
      );
    }
    Promise.allSettled(calls).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creds, activeSpaceId, isChildSpace, product.space_id]);

  const canEdit = canManageSpaceSettings(isChildSpace, space?.role);

  function flash(message: string) {
    setSaved(message);
    window.setTimeout(() => setSaved((cur) => (cur === message ? null : cur)), 2500);
  }

  async function savePolicy(patch: Partial<AssistantPolicy>, message: string) {
    if (!activeSpaceId || !creds) return;
    setSaving(true);
    setError(null);
    try {
      setPolicy(await updateAssistantPolicy(activeSpaceId, creds, patch));
      flash(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setSaving(false);
    }
  }

  async function saveModel(next: string) {
    if (!activeSpaceId || !creds) return;
    setSaving(true);
    setError(null);
    try {
      // A level valid for the previous model may not exist on the new one's own ladder — drop it
      // rather than carry over blindly, same rule as the chat dock's own model switch.
      const nextEffort = effort && isValidEffortLevel(next, effort) ? effort : undefined;
      const res = await updateModelConfig(activeSpaceId, creds, next, nextEffort);
      setModel(res.model);
      if (res.effort) setEffort(res.effort);
      else if (!nextEffort) setEffort(null);
      flash("Model updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change the model");
    } finally {
      setSaving(false);
    }
  }

  async function saveEffort(next: string) {
    if (!activeSpaceId || !creds) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updateModelConfig(activeSpaceId, creds, activeModel, next);
      setEffort(res.effort ?? next);
      flash("Effort updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change the effort setting");
    } finally {
      setSaving(false);
    }
  }

  if (!creds) return null;

  const activeModel = model ?? DEFAULT_WORKING_MODEL;
  const listLabel =
    policy?.approval_mode === "gate_listed"
      ? "Actions that always need your approval"
      : "Actions it never needs to ask about";
  const effortOptions = effortOptionsForModel(activeModel);

  const sections: Array<{ id: string; label: string }> = [
    { id: "autonomy", label: "Autonomy" },
    { id: "actions", label: "Approved actions" },
    { id: "shell", label: "Shell commands" },
    { id: "model", label: "Model and effort" },
    { id: "keys", label: "Your own AI keys" },
    { id: "voice", label: "Voice dictation" },
    { id: "channels", label: "Where it can be reached" },
    { id: "schedule", label: "Recurring work" },
    { id: "abilities", label: "What it can do" },
  ];

  return (
    <div className="ld-page">
      <div className="ld-inner">
        <div className="ld-crumb">
          <Link href={`/p/${product.slug}/dashboard`}>Dashboard</Link> / Space bot
        </div>
        <header className="ld-head">
          <h1>Space bot settings</h1>
          <span className="ld-head-sub">{activeSpaceName ?? product.product_name}</span>
        </header>

        {loading && <p className="ld-empty" role="status">Loading…</p>}
        {!canEdit && !loading && (
          <div className="ld-notice" role="status">
            {isChildSpace
              ? "You can see these settings but not change them — that needs the owner or an admin of this space."
              : "This space's assistant is configured by its owner in the builder dashboard."}
          </div>
        )}

        <div className="ld-settings-grid">
          <nav className="ld-settings-nav" aria-label="Space bot settings sections">
            {sections.map((section) => (
              <a key={section.id} href={`#sb-${section.id}`}>{section.label}</a>
            ))}
          </nav>

          <div className="ld-settings-cards">
            <section id="sb-autonomy" className="ld-card" aria-labelledby="sb-autonomy-title">
              <div className="ld-card-head"><strong id="sb-autonomy-title">Autonomy</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>
                {policy
                  ? presentAutonomyPolicy(policy).explanation
                  : "Choose the default approval behavior. This setting does not add capabilities or bypass role, scope, budget, or separate approval checks."}
              </p>
              {MODES.map((mode) => {
                const active = policy?.approval_mode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    className="ld-choice"
                    aria-pressed={active}
                    disabled={!canEdit || saving || active}
                    onClick={() => void savePolicy({ approval_mode: mode.id }, `Switched to "${mode.title}"`)}
                  >
                    <span className="ld-radio" aria-hidden="true" />
                    <span className="ld-setting-text">
                      <strong>{mode.title}</strong>
                      <span>{mode.desc}</span>
                    </span>
                    {active ? <span className="ld-pill ld-pill-good">Current</span> : null}
                  </button>
                );
              })}
            </section>

            <section id="sb-actions" className="ld-card" aria-labelledby="sb-actions-title">
              <div className="ld-card-head"><strong id="sb-actions-title">{listLabel}</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>
                {policy?.approval_mode === "gate_listed"
                  ? "Everything else runs without interrupting you. Add an action name exactly as it appears on an approval request."
                  : "Add an action here and the assistant stops asking about it. The name is shown on every approval request — copy it from there."}
              </p>
              <div className="ld-legacy lp-page">
                <ApprovedActionsEditor
                  actions={policy?.auto_approved_actions ?? []}
                  canEdit={canEdit}
                  busy={saving}
                  catalogue={capabilities?.prebuilts.map((p) => ({ script: p.name, description: p.description, operations: p.operations }))}
                  onAdd={(a) => void savePolicy({ auto_approved_actions: [...(policy?.auto_approved_actions ?? []), a] }, `Added ${a}`)}
                  onRemove={(a) => void savePolicy({ auto_approved_actions: (policy?.auto_approved_actions ?? []).filter((x) => x !== a) }, `Removed ${a}`)}
                />
              </div>
            </section>

            <section id="sb-shell" className="ld-card" aria-labelledby="sb-shell-title">
              <div className="ld-card-head"><strong id="sb-shell-title">Shell commands</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>Bash runs without asking by default. Turn this on to review each command first.</p>
              <div className="ld-legacy lp-page">
                <AskBeforeBashToggle
                  askBefore={policy?.ask_before_actions ?? []}
                  canEdit={canEdit}
                  busy={saving}
                  onChange={(next) =>
                    void savePolicy(
                      { ask_before_actions: next },
                      next.includes("Bash") ? "Bash now asks before running" : "Bash runs without asking",
                    )
                  }
                />
              </div>
            </section>

            <section id="sb-model" className="ld-card" aria-labelledby="sb-model-title">
              <div className="ld-card-head"><strong id="sb-model-title">Model and effort</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>What the assistant thinks with. A bigger model reasons better and costs more per message.</p>
              {ALLOWED_MODELS.map((m) => {
                const cap = capabilityForModel(m);
                const active = m === activeModel;
                return (
                  <button
                    key={m}
                    type="button"
                    className="ld-choice"
                    aria-pressed={active}
                    disabled={!canEdit || saving || active}
                    onClick={() => void saveModel(m)}
                  >
                    <span className="ld-radio" aria-hidden="true" />
                    <span className="ld-setting-text">
                      <strong>{modelLabel(m)}</strong>
                      <span>
                        {cap.reasoningLevels.length > 0
                          ? `Adjustable reasoning effort — ${cap.reasoningLevels.join(", ")}`
                          : "No configurable reasoning mode"}
                      </span>
                    </span>
                    {active ? <span className="ld-pill ld-pill-good">In use</span> : null}
                  </button>
                );
              })}
              <p className="ld-empty">
                This is the space-wide default. You can also pick a different model for one conversation from the bar
                under the message box — that choice only affects that chat.
              </p>
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Effort</strong>
                  <span>{effortOptions.find((o) => o.level === (effort ?? "low"))?.description ?? "How far the default model may reach for help when it delegates work."}</span>
                </span>
                <span className="ld-seg" role="group" aria-label="Effort">
                  {effortOptions.map((opt) => {
                    const active = (effort ?? "low") === opt.level;
                    return (
                      <button key={opt.level} type="button" aria-pressed={active} disabled={!canEdit || saving || active} onClick={() => void saveEffort(opt.level)}>
                        {opt.label}
                      </button>
                    );
                  })}
                </span>
              </div>
            </section>

            <section id="sb-keys" className="ld-card" aria-labelledby="sb-keys-title">
              <div className="ld-card-head"><strong id="sb-keys-title">Your own AI keys</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>
                Your plan&apos;s included models work out of the box on Naelao&apos;s connection. Add your own OpenRouter key to use any other
                model, or switch on &ldquo;Use my own OpenRouter key&rdquo; to run everything on your own account.
              </p>
              <div className="ld-legacy lp-page">
                {creds && activeSpaceId ? <ByokKeysPanel spaceId={activeSpaceId} creds={creds} canEdit={canEdit} /> : null}
              </div>
            </section>

            <section id="sb-voice" className="ld-card" aria-labelledby="sb-voice-title">
              <div className="ld-card-head"><strong id="sb-voice-title">Voice dictation</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>Which speech-to-text model the microphone button uses, from the models your plan includes.</p>
              <div className="ld-legacy lp-page">
                {creds && activeSpaceId ? <DictationSettingsPanel spaceId={activeSpaceId} creds={creds} canEdit={canEdit} /> : null}
              </div>
            </section>

            <section id="sb-channels" className="ld-card" aria-labelledby="sb-channels-title">
              <div className="ld-card-head"><strong id="sb-channels-title">Where it can be reached</strong></div>
              <p className="ld-empty" style={{ paddingTop: 0 }}>Channels customers can message the assistant on, besides this app.</p>
              <div className="ld-legacy lp-page">
                {creds && activeSpaceId ? (
                  <ChannelConnect
                    spaceId={activeSpaceId}
                    session={creds}
                    channels={channels}
                    canManage={canEdit}
                    onChanged={() => {
                      void listAssistantChannels(activeSpaceId, creds).then(setChannels).catch(() => undefined);
                    }}
                  />
                ) : (
                  <p className="ld-empty">Loading…</p>
                )}
              </div>
            </section>

            <section id="sb-schedule" className="ld-card" aria-labelledby="sb-schedule-title">
              <div className="ld-card-head"><strong id="sb-schedule-title">Recurring work</strong></div>
              {crons.length === 0 ? (
                <p className="ld-empty">
                  Nothing scheduled. Ask the assistant to do something regularly — &ldquo;review revenue every Monday&rdquo; — and it will appear here.
                </p>
              ) : (
                crons.map((j) => (
                  <div key={j.id} className="ld-setting">
                    <span className="ld-setting-text">
                      <strong>{j.name || j.id}</strong>
                      <span>{j.last_run_at ? `Last ran ${new Date(j.last_run_at).toLocaleString()}` : "Hasn't run yet"}</span>
                    </span>
                    <span className={`ld-pill ${j.enabled ? "ld-pill-good" : "ld-pill-warn"}`}>{j.enabled ? j.cron_expression : "Paused"}</span>
                  </div>
                ))
              )}
            </section>

            <section id="sb-abilities" className="ld-card" aria-labelledby="sb-abilities-title">
              <div className="ld-card-head">
                <strong id="sb-abilities-title">What it can do</strong>
                <Link className="ld-link" href={`/p/${product.slug}/discover?tab=workers`}>Configure individual agents →</Link>
              </div>
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Built-in scripts</strong>
                  <span>Shipped with the platform — web search and other general assistant capabilities.</span>
                </span>
                <span className="ld-pill">{capabilities?.prebuilt_count ?? "…"}</span>
              </div>
              <div className="ld-setting">
                <span className="ld-setting-text">
                  <strong>Learned skills</strong>
                  <span>Written by the assistant itself as it solves things. These build up with use.</span>
                </span>
                <span className="ld-pill">{capabilities?.skill_count ?? "…"}</span>
              </div>
            </section>

            {error && <p className="ld-error" role="alert">{error}</p>}
          </div>
        </div>
        {saved && <div className="ld-toast" role="status">{saved}</div>}
      </div>
    </div>
  );
}
