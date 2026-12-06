"use client";

// The agent library for whichever space is currently active.
//
// Two things were wrong here before: it listed `product.space_id` — the product ROOT — so someone
// inside a business saw a different space's agents (or none), and it declared configuring an agent
// "a builder capability", which stopped being true once the per-agent policy routes gained a
// business-membership floor. Each card now opens that agent's own settings page.
//
// Naelao Agent Templates: instead of every project agent being the same generic identity with
// different config bolted on by hand, a real, distinct configuration (tool list, autonomy,
// vertical instructions) can be instantiated here directly — created space-wide (not bound to any
// one project yet), so it immediately shows up as a choice in every project's "Default agent"
// picker and can be added to a project's own switcher from that project's own page.

import * as React from "react";
import { DiscoverNav } from "@/components/discover/DiscoverNav";
import Link from "next/link";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { useToast, Toast } from "@naelao/ui";
import {
  listAgentDefinitions,
  createCustomAgent,
  getAssistantCapabilities,
  listProjects,
  listArchetypes,
  getSkillsDirectory,
  getConnectorStatus,
  type Project,
  type AgentDefinitionSummary,
  type AssistantCapabilities,
  type ArchetypePreset,
  type DirectorySkill,
  type ConnectorInfo,
} from "@/lib/api";

/** Discover → Workers (formerly the /agents page). */
export function WorkersDiscover() {
  const product = useProduct();
  const { session } = useProductAuth();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();
  const { toast, show } = useToast();
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);

  const [projects, setProjects] = React.useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = React.useState(false);
  // Step 17: custom agent builder.
  const [customOpen, setCustomOpen] = React.useState(false);
  const [guidedDomainMode, setGuidedDomainMode] = React.useState(false);
  const [domainExpertise, setDomainExpertise] = React.useState("");
  const [domainAudience, setDomainAudience] = React.useState("");
  const [domainWorkflow, setDomainWorkflow] = React.useState("");
  const [domainLimits, setDomainLimits] = React.useState("");
  const [caps, setCaps] = React.useState<AssistantCapabilities | null>(null);
  const [cName, setCName] = React.useState("");
  const [cDesc, setCDesc] = React.useState("");
  const [cInstr, setCInstr] = React.useState("");
  const [cTools, setCTools] = React.useState<Set<string>>(new Set(["web-search", "knowledge-base", "code-exec", "project-journal"]));
  const [skillDirectory, setSkillDirectory] = React.useState<DirectorySkill[]>([]);
  const [connectorDirectory, setConnectorDirectory] = React.useState<ConnectorInfo[]>([]);
  const [cSkills, setCSkills] = React.useState<Set<string>>(new Set());
  const [cConnectors, setCConnectors] = React.useState<Set<string>>(new Set());
  const [cMode, setCMode] = React.useState<"always_ask" | "gate_unless_listed" | "yolo">("gate_unless_listed");
  const [cProject, setCProject] = React.useState<string>("");
  const [creating, setCreating] = React.useState(false);
  // AVOS plan step 5 — an optional capability-firewall archetype. Empty = unrestricted (the
  // tools checked above are used verbatim), matching the backend's own opt-in default.
  const [archetypes, setArchetypes] = React.useState<ArchetypePreset[]>([]);
  const [cArchetype, setCArchetype] = React.useState<string>("");

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(() => {
    if (!creds) return;
    setLoading(true);
    setFailed(false);
    listAgentDefinitions(activeSpaceId, creds)
      .then((a) => setAgents(a))
      // A load failure must never render as "you have no agents" — that reads as a fact about the
      // business rather than a fact about this request.
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => { refresh(); }, [refresh]);

  async function openCustomBuilder(guided = false) {
    if (!creds) return;
    setGuidedDomainMode(guided);
    if (guided) {
      setCName(""); setCDesc("");
      setDomainExpertise(""); setDomainAudience(""); setDomainWorkflow(""); setDomainLimits("");
      setCTools(new Set(["knowledge-base"]));
      setCSkills(new Set()); setCConnectors(new Set());
      setCMode("always_ask"); setCProject(""); setCArchetype("");
    }
    setCustomOpen(true);
    if (!caps) getAssistantCapabilities(activeSpaceId, creds).then(setCaps).catch(() => setCaps({ prebuilts: [], skills: [], prebuilt_count: 0, skill_count: 0 }));
    if (projects.length === 0) listProjects(activeSpaceId, creds).then(setProjects).catch(() => {});
    // AVOS plan step 5 — best-effort; an empty list just means the archetype picker offers only
    // "No restriction", which is the same behavior this had before archetypes existed.
    if (archetypes.length === 0) listArchetypes(activeSpaceId, creds).then(setArchetypes).catch(() => setArchetypes([]));
    if (skillDirectory.length === 0) getSkillsDirectory(activeSpaceId, creds).then((directory) => setSkillDirectory(directory?.skills ?? [])).catch(() => setSkillDirectory([]));
    if (connectorDirectory.length === 0) getConnectorStatus(activeSpaceId, creds).then(setConnectorDirectory).catch(() => setConnectorDirectory([]));
  }

  async function submitCustomAgent() {
    if (!creds || creating) return;
    if (!cName.trim() || (guidedDomainMode ? !domainExpertise.trim() || !domainAudience.trim() || !domainWorkflow.trim() || !domainLimits.trim() : !cInstr.trim())) {
      show(guidedDomainMode ? "Complete the domain, audience, workflow, and safety fields" : "Name and instructions are required");
      return;
    }
    const guidedInstructions = guidedDomainMode ? [
      `You are a domain worker for ${cName.trim()}.`,
      `Domain expertise supplied by the creator:\n${domainExpertise.trim()}`,
      `Intended audience and outcome:\n${domainAudience.trim()}`,
      `Workflow to follow:\n${domainWorkflow.trim()}`,
      `Safety limits and escalation rules:\n${domainLimits.trim()}`,
      "Use only information the user provides in this conversation and knowledge explicitly available in this user's own Space. State uncertainty, identify missing sources, and ask before taking actions. Do not claim professional credentials, regulatory compliance, or access to a template creator's private data.",
    ].join("\n\n") : cInstr.trim();
    setCreating(true);
    try {
      const created = await createCustomAgent(activeSpaceId, creds, {
        name: cName.trim(),
        ...(cDesc.trim() ? { description: cDesc.trim() } : {}),
        instructions: guidedInstructions,
        prebuilt_scripts: guidedDomainMode ? ["knowledge-base"] : [...cTools],
        skills: guidedDomainMode ? [] : [...cSkills],
        connectors: guidedDomainMode ? [] : [...cConnectors],
        approval_mode: guidedDomainMode ? "always_ask" : cMode,
        ...(cProject ? { project_id: cProject } : {}),
        // AVOS plan step 5 — the archetype, when one is chosen, clamps the tool list above to what
        // that role is allowed. Omitted entirely when unset, so an unrestricted custom agent is
        // still the default and existing behavior is unchanged.
        ...(cArchetype ? { archetype: cArchetype } : {}),
      });
      setCustomOpen(false);
      setCName(""); setCDesc(""); setCInstr(""); setCProject(""); setCArchetype("");
      setDomainExpertise(""); setDomainAudience(""); setDomainWorkflow(""); setDomainLimits("");
      setCTools(new Set()); setCSkills(new Set()); setCConnectors(new Set());
      // The archetype may have silently dropped some of the tools that were checked — say so,
      // rather than letting the agent later look like it "can't do what it was configured to do"
      // with no explanation anywhere.
      show(
        created.rejected_scripts && created.rejected_scripts.length > 0
          ? `${cName.trim()} created — its archetype doesn't allow: ${created.rejected_scripts.join(", ")}`
          : `${cName.trim()} created`
      );
      refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't create the agent");
    } finally {
      setCreating(false);
    }
  }

  const builderIncomplete = !cName.trim() || (guidedDomainMode ? !domainExpertise.trim() || !domainAudience.trim() || !domainWorkflow.trim() || !domainLimits.trim() : !cInstr.trim());
  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string, on: boolean) =>
    setter((prev) => { const next = new Set(prev); if (on) next.add(key); else next.delete(key); return next; });

  return (
    <div className="page-view lp-page lp-bx lp-workers">
      <div className="lp-bx-inner">
        <header className="lp-bx-head">
          <h1>Workers</h1>
          <span className="lp-bx-tagline">
            The specialist workers in {isChildSpace && activeSpaceName ? activeSpaceName : product.product_name}, alongside your assistant. Open one to set what it may do on its own.
          </span>
          <div className="lp-bx-actions">
            <button type="button" className="lp-bx-btn" onClick={() => void openCustomBuilder(true)}>Create domain worker</button>
            <button type="button" className="lp-bx-btn lp-bx-btn-dark" onClick={() => void openCustomBuilder()}>
              <LiveIcon name="plus" size={16} />
              Create custom worker
            </button>
          </div>
        </header>
        <DiscoverNav />

        {customOpen && (
          <section role="dialog" aria-label={guidedDomainMode ? "Create a domain worker" : "Create a worker"} className="lp-bx-card lp-wk-builder">
            <div className="lp-wk-builder-head">
              <h2>{guidedDomainMode ? "Create a domain worker" : "Create a worker"}</h2>
              <button type="button" className="lp-bx-btn lp-bx-btn-sm" aria-label="Close" onClick={() => setCustomOpen(false)}>
                <LiveIcon name="close" size={14} />
              </button>
            </div>
            <div className="lp-wk-two">
              <label className="lp-bx-field">
                Name
                <input value={cName} onChange={(e) => setCName(e.target.value)} placeholder="e.g. SEO Writer" />
              </label>
              {!guidedDomainMode && <label className="lp-bx-field">
                Short description (optional)
                <input value={cDesc} onChange={(e) => setCDesc(e.target.value)} placeholder="What it does, in a line" />
              </label>}
            </div>
            {guidedDomainMode ? <>
              <p className="lp-bx-muted">Describe the worker in everyday language. This creates an approval-gated worker in the active Space; packaging, sharing, or publishing it is a separate step.</p>
              <label className="lp-bx-field">
                What expertise should it use?
                <textarea value={domainExpertise} onChange={(e) => setDomainExpertise(e.target.value)} rows={3} placeholder="Describe the domain knowledge and principles the worker should apply…" />
              </label>
              <label className="lp-bx-field">
                Who will use it, and what should it help them do?
                <textarea value={domainAudience} onChange={(e) => setDomainAudience(e.target.value)} rows={2} placeholder="For example: help new staff prepare a checklist before a supervisor reviews it…" />
              </label>
              <label className="lp-bx-field">
                What steps should it follow?
                <textarea value={domainWorkflow} onChange={(e) => setDomainWorkflow(e.target.value)} rows={3} placeholder="Describe the usual steps, including what information it should ask for…" />
              </label>
              <label className="lp-bx-field">
                What must it avoid, and when should it ask a person for help?
                <textarea value={domainLimits} onChange={(e) => setDomainLimits(e.target.value)} rows={3} placeholder="List prohibited actions, sensitive information boundaries, and escalation cases…" />
              </label>
              <div role="note" className="lp-wk-note">
                Tool actions require approval. The worker uses this Space&apos;s knowledge only; it does not inherit a creator&apos;s private files or data from another Space. Add and review approved source material in this Space before relying on it.
              </div>
            </> : <label className="lp-bx-field">
              Instructions
              <textarea value={cInstr} onChange={(e) => setCInstr(e.target.value)} rows={5} placeholder="How this agent should behave, what it's for, any rules it must follow…" />
            </label>}
            {!guidedDomainMode && <fieldset className="lp-bx-fieldset">
              <legend>Tools it can use</legend>
              {caps === null ? <p className="lp-bx-muted">Loading…</p> : (
                <div className="lp-wk-checks">
                  {caps.prebuilts.map((p) => (
                    <label key={p.name} className="lp-bx-check">
                      <input type="checkbox" checked={cTools.has(p.name)} onChange={(e) => toggleIn(setCTools, p.name, e.target.checked)} />
                      <span title={p.description}>{p.name}</span>
                    </label>
                  ))}
                </div>
              )}
              <p className="lp-bx-muted">r2-workspace, memory and notifications are always included.</p>
            </fieldset>}
            {!guidedDomainMode && <fieldset className="lp-bx-fieldset">
              <legend>Skills directory</legend>
              {skillDirectory.length === 0 ? <p className="lp-bx-muted">No installable skills are available yet.</p> : (
                <div className="lp-wk-checks lp-wk-scroll">
                  {skillDirectory.map((skill) => (
                    <label key={skill.name} className="lp-bx-check">
                      <input type="checkbox" checked={cSkills.has(skill.name)} onChange={(e) => toggleIn(setCSkills, skill.name, e.target.checked)} />
                      <span><strong>{skill.name}</strong><small>{skill.description}</small></span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>}
            {!guidedDomainMode && <fieldset className="lp-bx-fieldset">
              <legend>Connected apps</legend>
              {connectorDirectory.length === 0 ? <p className="lp-bx-muted">No connected apps are available yet.</p> : (
                <div className="lp-wk-checks lp-wk-scroll">
                  {connectorDirectory.map((connector) => (
                    <label key={connector.id} className="lp-bx-check" data-disabled={!connector.connected || undefined}>
                      <input type="checkbox" disabled={!connector.connected} checked={cConnectors.has(connector.id)} onChange={(e) => toggleIn(setCConnectors, connector.id, e.target.checked)} />
                      <span><strong>{connector.name}</strong><small>{connector.connected ? connector.category : "Connect this app first"}</small></span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>}
            <div className="lp-wk-two">
              {!guidedDomainMode && <label className="lp-bx-field">
                Archetype (optional)
                <select value={cArchetype} onChange={(e) => setCArchetype(e.target.value)}>
                  <option value="">No restriction — use exactly the tools checked above</option>
                  {archetypes.map((a) => <option key={a.role} value={a.role}>{a.label}</option>)}
                </select>
                {cArchetype && <small className="lp-bx-muted">
                  {archetypes.find((a) => a.role === cArchetype)?.description}
                  {" "}Anything checked above outside this role&apos;s allowed tools won&apos;t be granted.
                </small>}
              </label>}
              {!guidedDomainMode && <label className="lp-bx-field">
                Autonomy
                <select value={cMode} onChange={(e) => setCMode(e.target.value as typeof cMode)}>
                  <option value="always_ask">Always ask before acting</option>
                  <option value="gate_unless_listed">Ask for anything not pre-approved</option>
                  <option value="yolo">Run within granted access and limits</option>
                </select>
              </label>}
              <label className="lp-bx-field">
                Project (optional)
                <select value={cProject} onChange={(e) => setCProject(e.target.value)}>
                  <option value="">No project (space-wide)</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            </div>
            <div className="lp-bx-row-actions lp-wk-end">
              <button type="button" className="lp-bx-btn" onClick={() => setCustomOpen(false)}>Cancel</button>
              <button type="button" className="lp-bx-btn lp-bx-btn-dark" disabled={creating || builderIncomplete} onClick={() => void submitCustomAgent()}>
                {creating ? "Creating…" : "Create worker"}
              </button>
            </div>
          </section>
        )}

        {loading ? (
          <div className="lp-bx-card lp-bx-empty"><output>Loading…</output></div>
        ) : failed ? (
          <div className="lp-bx-card lp-bx-alert" role="alert">
            <span>Couldn&apos;t load the agent list just now.</span>
            <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : (
          <div className="lp-bx-grid">
            {agents.map((a) => {
              const color = botColor(a.id);
              return (
                <Link
                  key={a.id}
                  href={`/p/${product.slug}/agents/${encodeURIComponent(a.id)}`}
                  className="lp-bx-card lp-bx-bot lp-wk-card"
                  style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}
                >
                  <div className="lp-bx-bot-head">
                    <LiveBotAvatar id={a.id} name={a.name ?? a.id} size={44} />
                    <span className="lp-bx-bot-name">
                      <strong>{a.name ?? a.id}</strong>
                      <span>Worker</span>
                    </span>
                  </div>
                  <p className="lp-wk-desc">{a.description || "No description yet."}</p>
                  <span className="lp-bx-link lp-wk-open">Configure →</span>
                </Link>
              );
            })}
            <button type="button" className="lp-bx-hire" onClick={() => void openCustomBuilder()}>
              <span className="lp-bx-hire-icon" aria-hidden="true"><LiveIcon name="plus" size={20} /></span>
              <strong>Create a worker</strong>
              <span>{agents.length === 0 ? "No workers here yet. Your Space Assistant can delegate work; create a reusable worker here when you need one." : "Give it instructions, tools and how much it may do on its own."}</span>
            </button>
          </div>
        )}
      </div>
      <Toast toast={toast} />
    </div>
  );
}
