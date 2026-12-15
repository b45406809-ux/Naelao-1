"use client";

// One agent's own settings.
//
// Per-agent policy already existed as an inline expander tucked inside a dashboard tile, which
// meant "configure this agent" was a thing you had to already know was there. This is the page it
// should have been: what the agent is, what it may do unattended, and which actions always come
// back to a human.
//
// An agent with no override of its own inherits the space-wide assistant policy — the same
// three-step fallback SpaceDO's resolveAgentPolicy documents. That's stated on the page rather
// than left as an empty form, because "no override" and "allowed nothing" look identical
// otherwise.

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { botColor } from "@/lib/bot-color";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getAgentPolicy,
  updateAgentPolicy,
  getAssistantPolicy,
  listAgentDefinitions,
  listMySpaces,
  getAssistantCapabilities,
  type AgentPolicy,
  type AssistantPolicy,
  type AgentDefinitionSummary,
  type SpaceSummary,
  type AssistantCapabilities,
} from "@/lib/api";
import { ApprovedActionsEditor } from "@/components/ApprovedActionsEditor";
import { canManageSpaceSettings } from "@/lib/roles";

export default function AgentDetailPage() {
  const product = useProduct();
  const params = useParams<{ agentId: string }>();
  const agentId = decodeURIComponent(String(params?.agentId ?? ""));
  const creds = useSessionCredentials();
  const { activeSpaceId, isChildSpace } = useActiveSpace();

  const [agent, setAgent] = React.useState<AgentDefinitionSummary | null>(null);
  const [policy, setPolicy] = React.useState<AgentPolicy | null>(null);
  const [spacePolicy, setSpacePolicy] = React.useState<AssistantPolicy | null>(null);
  const [space, setSpace] = React.useState<SpaceSummary | null>(null);
  const [capabilities, setCapabilities] = React.useState<AssistantCapabilities | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!creds || !activeSpaceId || !agentId) return;
    let cancelled = false;
    setLoading(true);
    const settle = <T,>(p: Promise<T>, set: (v: T) => void) =>
      p.then((v) => { if (!cancelled) set(v); }).catch(() => {});

    const calls = [
      settle(getAgentPolicy(activeSpaceId, agentId, creds), setPolicy),
      settle(getAssistantPolicy(activeSpaceId, creds), setSpacePolicy),
      settle(listAgentDefinitions(activeSpaceId, creds).then((list) => list.find((a) => a.id === agentId) ?? null), setAgent),
      settle(getAssistantCapabilities(activeSpaceId, creds), setCapabilities),
    ];
    if (isChildSpace) {
      calls.push(
        settle(listMySpaces(product.space_id, creds).then((l) => l.find((b) => b.id === activeSpaceId) ?? null), setSpace)
      );
    }
    Promise.allSettled(calls).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creds, activeSpaceId, agentId, isChildSpace, product.space_id]);

  const canEdit = canManageSpaceSettings(isChildSpace, space?.role);

  function flash(message: string) {
    setSaved(message);
    window.setTimeout(() => setSaved((cur) => (cur === message ? null : cur)), 2500);
  }

  async function save(patch: Partial<AgentPolicy>, message: string) {
    if (!activeSpaceId || !creds) return;
    setSaving(true);
    setError(null);
    try {
      setPolicy(await updateAgentPolicy(activeSpaceId, agentId, creds, patch));
      flash(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setSaving(false);
    }
  }

  if (!creds) return null;

  const isAutonomous = policy?.approval_mode === "yolo";
  // The agent's own list is empty AND the space has one → this agent is running on the inherited
  // policy, which is worth saying out loud.
  const inheriting = (policy?.auto_approved_actions?.length ?? 0) === 0 && (spacePolicy?.auto_approved_actions?.length ?? 0) > 0;

  const color = botColor(agentId);
  const name = agent?.name ?? agentId;
  const MODES = [
    { id: "always_ask" as const, title: "Ask first", desc: "Prompts before actions unless they are explicitly pre-approved. Granted tools and budget limits still apply." },
    { id: "yolo" as const, title: "Run within limits", desc: "Runs without an extra prompt within its granted tools and configured limits. Separate approval gates still apply." },
  ];

  return (
    <div
      className="page-view lp-page lp-bs lp-wk-detail"
      style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}
    >
      <div className="lp-bs-inner">
        <nav className="lp-wk-crumb" aria-label="Breadcrumb">
          <Link href={`/p/${product.slug}/discover?tab=workers`}>Workers</Link>
          <span aria-hidden="true"> / </span>
          <span>{name}</span>
        </nav>
        <header className="lp-bx-head">
          <h1>
            <LiveBotAvatar id={agentId} name={name} size={36} />
            <span>{name}</span>
          </h1>
          <span className="lp-bx-tagline">
            {agent?.description ?? "A specialist agent in this space. It works on the projects it's assigned to."}
          </span>
        </header>

        {loading && <p className="lp-bx-muted" role="status">Loading…</p>}

        {!canEdit && !loading && (
          <div className="lp-bs-paused" role="note">
            {isChildSpace
              ? "You can see this agent's settings but not change them — that needs the owner or an admin of this space."
              : "This space's agents are configured by its owner in the builder dashboard."}
          </div>
        )}

        <div className="lp-bs-grid">
          <div className="lp-bs-col">
            <section className="lp-bx-card" aria-labelledby="wk-autonomy">
              <h2 id="wk-autonomy" className="lp-bs-title">Autonomy</h2>
              <p className="lp-bx-muted lp-wk-intro">Whether this agent checks with a human before it does something with real consequences, independently of the rest of the space.</p>
              <div role="radiogroup" aria-labelledby="wk-autonomy" className="lp-wk-modes">
                {MODES.map((mode) => {
                  const active = policy?.approval_mode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className="lp-wk-mode"
                      disabled={!canEdit || saving || active}
                      onClick={() => void save({ approval_mode: mode.id }, `Switched to "${mode.title}"`)}
                    >
                      <span className="lp-wk-mode-text">
                        <strong>{mode.title}</strong>
                        <span>{mode.desc}</span>
                      </span>
                      {active ? <span className="lp-bs-pill lp-bs-pill-good">Current</span> : canEdit ? <span className="lp-bs-pill lp-bs-pill-muted">Use this</span> : null}
                    </button>
                  );
                })}
              </div>
              {isAutonomous && (
                <p className="lp-bx-muted lp-bs-gap">
                  This setting does not add tools or bypass role, scope, budget, or separate approval checks. Its run activity remains visible in the feed.
                </p>
              )}
            </section>

            <section className="lp-bx-card" aria-labelledby="wk-actions">
              <h2 id="wk-actions" className="lp-bs-title">Actions it never needs to ask about</h2>
              <p className="lp-bx-muted lp-wk-intro">Named exactly as they appear on an approval request. Anything here runs without interrupting anyone.</p>
              <ApprovedActionsEditor
                actions={policy?.auto_approved_actions ?? []}
                canEdit={canEdit}
                busy={saving}
                catalogue={capabilities?.prebuilts.map((p) => ({ script: p.name, description: p.description, operations: p.operations }))}
                onAdd={(a) => void save({ auto_approved_actions: [...(policy?.auto_approved_actions ?? []), a] }, `Added ${a}`)}
                onRemove={(a) => void save({ auto_approved_actions: (policy?.auto_approved_actions ?? []).filter((x) => x !== a) }, `Removed ${a}`)}
              />
              {inheriting && (
                <p className="lp-bx-muted lp-bs-gap">
                  This agent has no list of its own, so it follows the space-wide one
                  ({spacePolicy?.auto_approved_actions.length} action
                  {spacePolicy?.auto_approved_actions.length === 1 ? "" : "s"}). Adding anything here gives this agent its own
                  list instead.{" "}
                  <Link className="lp-bx-link" href={`/p/${product.slug}/dashboard/assistant`}>See the space-wide settings →</Link>
                </p>
              )}
            </section>
          </div>

          <div className="lp-bs-col">
            <section className="lp-bx-card" aria-labelledby="wk-about">
              <h2 id="wk-about" className="lp-bs-title">About this agent</h2>
              <div className="lp-bs-cap">
                <span>Identifier<small className="lp-wk-sub">What appears in approval requests and the activity feed.</small></span>
                <code className="lp-wk-code">{agentId}</code>
              </div>
              <div className="lp-bs-cap">
                <span>Instructions<small className="lp-wk-sub">An agent&apos;s own prompt is set by whoever authored the template it came from.</small></span>
                <span className="lp-bs-pill lp-bs-pill-muted">Not editable here</span>
              </div>
            </section>
            {error && <p className="lp-bx-error" role="alert">{error}</p>}
            {saved && <p className="lp-bx-muted" role="status">{saved}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
