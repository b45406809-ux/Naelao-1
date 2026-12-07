"use client";

// Live plan UI — Create a worker (V1 board "Create a worker · step rail, apps, live preview and
// sandbox"). Three columns: a step rail (Role → Instructions → Apps and skills → Autonomy → Test
// run), the current step's form, and a live preview of how the worker will appear plus a sandbox.
//
// Everything is wired to the same routes the old inline builder used (archetypes, assistant
// capabilities, skills directory, connector status, POST /agents/custom). The sandbox opens once
// the worker exists: a test message runs a Rehearse dry run (POST /spaces/:id/rehearsals) of the
// real worker and its reply is the list of steps it would take, each marked alone or asks you.
// Nothing runs or is sent, and it never shows invented replies.

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import "@/app/live-worker.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { RehearsalStepsRow, useRehearsal } from "@/components/live/RehearsalSteps";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  createCustomAgent,
  getAssistantCapabilities,
  getConnectorStatus,
  getSkillsDirectory,
  listArchetypes,
  listProjects,
  type ArchetypePreset,
  type AssistantCapabilities,
  type ConnectorInfo,
  type DirectorySkill,
  type Project,
} from "@/lib/api";

type StepKey = "role" | "instructions" | "apps" | "autonomy" | "test";
const STEPS: Array<{ key: StepKey; label: string }> = [
  { key: "role", label: "Role" },
  { key: "instructions", label: "Instructions" },
  { key: "apps", label: "Apps and skills" },
  { key: "autonomy", label: "Autonomy" },
  { key: "test", label: "Test run" },
];
type Mode = "always_ask" | "gate_unless_listed" | "yolo";
const MODES: Array<{ key: Mode; title: string; sub: string }> = [
  { key: "always_ask", title: "Always ask", sub: "It proposes, you press go on every step." },
  { key: "gate_unless_listed", title: "Ask for anything not pre-approved", sub: "Runs approved actions, asks for the rest." },
  { key: "yolo", title: "Run within granted access", sub: "Works alone inside its apps and limits. Asks only past a limit." },
];
const SKILLS_SHOWN = 8;

export function CreateWorker() {
  const product = useProduct();
  const router = useRouter();
  const params = useSearchParams();
  const domainMode = params.get("mode") === "domain";
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const creds = React.useMemo(
    () => (session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null),
    [session],
  );

  const [step, setStep] = React.useState<StepKey>("role");
  const [name, setName] = React.useState("");
  const [job, setJob] = React.useState("");
  const [instructions, setInstructions] = React.useState("");
  const [expertise, setExpertise] = React.useState("");
  const [audience, setAudience] = React.useState("");
  const [workflow, setWorkflow] = React.useState("");
  const [limits, setLimits] = React.useState("");
  const [archetype, setArchetype] = React.useState("");
  const [tools, setTools] = React.useState<Set<string>>(
    () => new Set(domainMode ? ["knowledge-base"] : ["web-search", "knowledge-base", "code-exec", "project-journal"]),
  );
  const [skills, setSkills] = React.useState<Set<string>>(new Set());
  const [connectors, setConnectors] = React.useState<Set<string>>(new Set());
  const [mode, setMode] = React.useState<Mode>(domainMode ? "always_ask" : "gate_unless_listed");
  const [projectId, setProjectId] = React.useState("");
  const [showAllSkills, setShowAllSkills] = React.useState(false);

  const [archetypes, setArchetypes] = React.useState<ArchetypePreset[]>([]);
  const [caps, setCaps] = React.useState<AssistantCapabilities | null>(null);
  const [skillDirectory, setSkillDirectory] = React.useState<DirectorySkill[] | null>(null);
  const [connectorDirectory, setConnectorDirectory] = React.useState<ConnectorInfo[] | null>(null);
  const [projects, setProjects] = React.useState<Project[]>([]);

  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<{ id: string; rejected: string[]; projectId: string; name: string } | null>(null);
  // Sandbox test: a dry run of the created worker (never before it exists).
  const sandboxTarget = React.useMemo(
    () => (created ? { agentId: created.id, botName: created.name, ...(created.projectId ? { projectId: created.projectId } : {}) } : null),
    [created],
  );
  const sandbox = useRehearsal(activeSpaceId, creds, sandboxTarget);

  React.useEffect(() => {
    if (!creds) return;
    listArchetypes(activeSpaceId, creds).then(setArchetypes).catch(() => setArchetypes([]));
    getAssistantCapabilities(activeSpaceId, creds).then(setCaps).catch(() => setCaps({ prebuilts: [], skills: [], prebuilt_count: 0, skill_count: 0 }));
    getSkillsDirectory(activeSpaceId, creds).then((d) => setSkillDirectory(d?.skills ?? [])).catch(() => setSkillDirectory([]));
    getConnectorStatus(activeSpaceId, creds).then(setConnectorDirectory).catch(() => setConnectorDirectory([]));
    listProjects(activeSpaceId, creds).then(setProjects).catch(() => setProjects([]));
  }, [activeSpaceId, creds]);

  const toggle = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const instructionsDone = domainMode
    ? Boolean(expertise.trim() && audience.trim() && workflow.trim() && limits.trim())
    : Boolean(instructions.trim());
  const done: Record<StepKey, boolean> = {
    role: Boolean(name.trim()),
    instructions: instructionsDone,
    apps: step === "autonomy" || step === "test",
    autonomy: step === "test",
    test: created !== null,
  };
  const stepIndex = STEPS.findIndex((item) => item.key === step);
  const next = STEPS[stepIndex + 1];
  const back = STEPS[stepIndex - 1];
  const canCreate = done.role && done.instructions && !creating && !created;
  const backHref = `/p/${product.slug}/discover?tab=workers`;

  async function create() {
    if (!creds || !canCreate) return;
    const finalInstructions = domainMode
      ? [
          `You are a domain worker for ${name.trim()}.`,
          `Domain expertise supplied by the creator:\n${expertise.trim()}`,
          `Intended audience and outcome:\n${audience.trim()}`,
          `Workflow to follow:\n${workflow.trim()}`,
          `Safety limits and escalation rules:\n${limits.trim()}`,
          "Use only information the user provides in this conversation and knowledge explicitly available in this user's own Space. State uncertainty, identify missing sources, and ask before taking actions. Do not claim professional credentials, regulatory compliance, or access to a template creator's private data.",
        ].join("\n\n")
      : instructions.trim();
    setCreating(true);
    setError(null);
    try {
      const result = await createCustomAgent(activeSpaceId, creds, {
        name: name.trim(),
        ...(job.trim() ? { description: job.trim() } : {}),
        instructions: finalInstructions,
        prebuilt_scripts: domainMode ? ["knowledge-base"] : [...tools],
        skills: domainMode ? [] : [...skills],
        connectors: domainMode ? [] : [...connectors],
        approval_mode: domainMode ? "always_ask" : mode,
        ...(projectId ? { project_id: projectId } : {}),
        ...(archetype ? { archetype } : {}),
      });
      setCreated({ id: result.agent_id, rejected: result.rejected_scripts ?? [], projectId, name: name.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create the worker");
    } finally {
      setCreating(false);
    }
  }

  const skillsList = skillDirectory ?? [];
  const shownSkills = showAllSkills
    ? skillsList
    : [...skillsList.filter((s) => skills.has(s.name)), ...skillsList.filter((s) => !skills.has(s.name))].slice(0, SKILLS_SHOWN);
  const previewName = name.trim() || "New worker";
  const previewJob = job.trim() || "Worker";

  return (
    <div className="page-view lp-wkc">
      <header className="lp-wkc-head">
        <div>
          <div className="lp-wkc-crumb">
            <Link href={backHref}>Bots</Link> › New worker
          </div>
          <h1>{domainMode ? "Create a domain worker" : "Create a worker"}</h1>
        </div>
        <button type="button" className="lp-wkc-btn" onClick={() => router.push(backHref)}>Cancel</button>
      </header>

      <div className="lp-wkc-grid">
        {/* Step rail */}
        <nav className="lp-wkc-card lp-wkc-rail" aria-label="Steps">
          <div className="lp-wkc-label">New worker</div>
          <ol>
            {STEPS.map((item, index) => {
              const state = item.key === step ? "current" : done[item.key] ? "done" : "todo";
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    className="lp-wkc-step"
                    data-state={state}
                    aria-current={item.key === step ? "step" : undefined}
                    onClick={() => setStep(item.key)}
                  >
                    <span className="lp-wkc-step-dot" aria-hidden="true">
                      {state === "done" ? <LiveIcon name="check" size={12} /> : index + 1}
                    </span>
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="lp-wkc-rail-note">
            {domainMode ? (
              <>Describe the work in everyday language. Tool actions always ask first. <Link href={`/p/${product.slug}/agents/new`}>Use the full builder</Link></>
            ) : (
              <>Or describe it in plain words: <Link href={`/p/${product.slug}/agents/new?mode=domain`}>guided domain worker</Link></>
            )}
          </p>
        </nav>

        {/* Current step */}
        <section className="lp-wkc-card lp-wkc-main" aria-label={STEPS[stepIndex]?.label ?? "Step"}>
          <div className="lp-wkc-scroll">
            <div className="lp-wkc-two">
              <label className="lp-wkc-field">
                <span className="lp-wkc-label">Name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pia" disabled={Boolean(created)} />
              </label>
              <label className="lp-wkc-field">
                <span className="lp-wkc-label">Job</span>
                <input value={job} onChange={(e) => setJob(e.target.value)} placeholder="e.g. Bookings and client messages" disabled={Boolean(created)} />
              </label>
            </div>

            {!domainMode && (step === "role" || step === "apps") && (
              <div className="lp-wkc-block">
                <span className="lp-wkc-label">Archetype</span>
                <div className="lp-wkc-chips" role="group" aria-label="Archetype">
                  <button type="button" className="lp-wkc-chip" aria-pressed={archetype === ""} onClick={() => setArchetype("")}>No restriction</button>
                  {archetypes.map((item) => (
                    <button key={item.role} type="button" className="lp-wkc-chip" aria-pressed={archetype === item.role} title={item.description} onClick={() => setArchetype(item.role)}>
                      {item.label}
                    </button>
                  ))}
                </div>
                {archetype && (
                  <p className="lp-wkc-muted">
                    {archetypes.find((item) => item.role === archetype)?.description} Tools outside this role won&apos;t be granted.
                  </p>
                )}
              </div>
            )}

            {step === "role" && (
              <label className="lp-wkc-field lp-wkc-block">
                <span className="lp-wkc-label">Project</span>
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">No project (space-wide)</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}

            {step === "instructions" && (domainMode ? (
              <div className="lp-wkc-block lp-wkc-stack">
                <label className="lp-wkc-field"><span className="lp-wkc-label">What expertise should it use?</span>
                  <textarea rows={3} value={expertise} onChange={(e) => setExpertise(e.target.value)} placeholder="The domain knowledge and principles it should apply…" /></label>
                <label className="lp-wkc-field"><span className="lp-wkc-label">Who will use it, and for what?</span>
                  <textarea rows={2} value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="For example: help new staff prepare a checklist…" /></label>
                <label className="lp-wkc-field"><span className="lp-wkc-label">What steps should it follow?</span>
                  <textarea rows={3} value={workflow} onChange={(e) => setWorkflow(e.target.value)} placeholder="The usual steps, including what it should ask for…" /></label>
                <label className="lp-wkc-field"><span className="lp-wkc-label">What must it avoid, and when should it ask a person?</span>
                  <textarea rows={3} value={limits} onChange={(e) => setLimits(e.target.value)} placeholder="Prohibited actions, sensitive information, escalation cases…" /></label>
                <p className="lp-wkc-muted">The worker uses this Space&apos;s knowledge only; it doesn&apos;t inherit a creator&apos;s private files or data from another Space.</p>
              </div>
            ) : (
              <label className="lp-wkc-field lp-wkc-block">
                <span className="lp-wkc-label">Instructions</span>
                <textarea rows={9} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="How this worker should behave, what it's for, any rules it must follow…" />
              </label>
            ))}

            {step === "apps" && (domainMode ? (
              <p className="lp-wkc-muted lp-wkc-block">A domain worker uses this Space&apos;s knowledge base only. Use the full builder to give it apps and skills.</p>
            ) : (
              <>
                <div className="lp-wkc-block">
                  <span className="lp-wkc-label">Connected apps</span>
                  {connectorDirectory === null ? <p className="lp-wkc-muted">Loading…</p> : connectorDirectory.length === 0 ? (
                    <p className="lp-wkc-muted">No connected apps yet. <Link href={`/p/${product.slug}/connectors`}>Connect an app</Link></p>
                  ) : (
                    <div className="lp-wkc-apps">
                      {connectorDirectory.map((app) => {
                        const on = connectors.has(app.id);
                        return (
                          <div key={app.id} className="lp-wkc-app" data-off={!app.connected || undefined}>
                            <span className="lp-wkc-app-mark" aria-hidden="true">
                              {app.logo ? <img src={app.logo} alt="" /> : (app.name.trim()[0] ?? "?").toUpperCase()}
                            </span>
                            <span className="lp-wkc-app-text">
                              <strong>{app.name}</strong>
                              <span>{app.connected ? app.summary || app.category : "Connect this app first"}</span>
                            </span>
                            {app.connected && <span className="lp-wkc-pill">{on ? "Allowed" : "Off"}</span>}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={on}
                              aria-label={`Let ${previewName} use ${app.name}`}
                              className="lp-wkc-switch"
                              disabled={!app.connected}
                              onClick={() => toggle(setConnectors, app.id)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="lp-wkc-block">
                  <span className="lp-wkc-label">Skills</span>
                  {skillDirectory === null ? <p className="lp-wkc-muted">Loading…</p> : skillsList.length === 0 ? (
                    <p className="lp-wkc-muted">No installable skills are available yet.</p>
                  ) : (
                    <>
                      <div className="lp-wkc-chips">
                        {shownSkills.map((skill) => (
                          <button key={skill.name} type="button" className="lp-wkc-chip lp-wkc-chip-sm" aria-pressed={skills.has(skill.name)} title={skill.description} onClick={() => toggle(setSkills, skill.name)}>
                            {skills.has(skill.name) ? "✓ " : "+ "}{skill.name}
                          </button>
                        ))}
                      </div>
                      {skillsList.length > SKILLS_SHOWN && (
                        <button type="button" className="lp-wkc-link" onClick={() => setShowAllSkills((v) => !v)}>
                          {showAllSkills ? "Show fewer" : `Browse skills directory · ${skillsList.length} →`}
                        </button>
                      )}
                    </>
                  )}
                </div>
                <div className="lp-wkc-block">
                  <span className="lp-wkc-label">Tools</span>
                  {caps === null ? <p className="lp-wkc-muted">Loading…</p> : (
                    <div className="lp-wkc-chips">
                      {caps.prebuilts.map((tool) => (
                        <button key={tool.name} type="button" className="lp-wkc-chip lp-wkc-chip-sm" aria-pressed={tools.has(tool.name)} title={tool.description} onClick={() => toggle(setTools, tool.name)}>
                          {tools.has(tool.name) ? "✓ " : "+ "}{tool.name}
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="lp-wkc-muted">Workspace files, memory and notifications are always included.</p>
                </div>
              </>
            ))}

            {step === "autonomy" && (
              <div className="lp-wkc-block">
                <span className="lp-wkc-label">How much {previewName} does alone</span>
                {domainMode ? (
                  <p className="lp-wkc-muted">Domain workers always ask before acting.</p>
                ) : (
                  <div className="lp-wkc-modes" role="radiogroup" aria-label="Autonomy">
                    {MODES.map((item) => (
                      <button key={item.key} type="button" role="radio" aria-checked={mode === item.key} className="lp-wkc-mode" onClick={() => setMode(item.key)}>
                        <span className="lp-wkc-radio" aria-hidden="true" />
                        <span><strong>{item.title}</strong><span>{item.sub}</span></span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {step === "test" && (
              <div className="lp-wkc-block lp-wkc-stack">
                <span className="lp-wkc-label">Review</span>
                <dl className="lp-wkc-review">
                  <div><dt>Name</dt><dd>{name.trim() || "Missing"}</dd></div>
                  <div><dt>Job</dt><dd>{job.trim() || "—"}</dd></div>
                  <div><dt>Instructions</dt><dd>{instructionsDone ? "Written" : "Missing"}</dd></div>
                  {!domainMode && <div><dt>Apps</dt><dd>{connectors.size ? `${connectors.size} allowed` : "None"}</dd></div>}
                  {!domainMode && <div><dt>Skills</dt><dd>{skills.size ? [...skills].join(", ") : "None"}</dd></div>}
                  <div><dt>Autonomy</dt><dd>{MODES.find((item) => item.key === (domainMode ? "always_ask" : mode))?.title}</dd></div>
                </dl>
                {created ? (
                  <p className="lp-wkc-ok" role="status">
                    {previewName} is created{created.rejected.length ? `. Its archetype doesn't allow: ${created.rejected.join(", ")}` : ""}.
                  </p>
                ) : !canCreate && !creating ? (
                  <p className="lp-wkc-muted">Add a name and instructions before creating the worker.</p>
                ) : null}
                {error && <p className="lp-wkc-error" role="alert">{error}</p>}
              </div>
            )}
          </div>

          <footer className="lp-wkc-foot">
            {back && !created && <button type="button" className="lp-wkc-btn" onClick={() => setStep(back.key)}>Back</button>}
            {next ? (
              <button type="button" className="lp-wkc-btn lp-wkc-btn-dark" onClick={() => setStep(next.key)}>
                <LiveIcon name="arrow" size={14} /> Continue to {next.label.toLowerCase()}
              </button>
            ) : created ? (
              <Link className="lp-wkc-btn lp-wkc-btn-dark" href={`/p/${product.slug}/agents/${encodeURIComponent(created.id)}`}>Open {previewName}</Link>
            ) : (
              <button type="button" className="lp-wkc-btn lp-wkc-btn-dark" disabled={!canCreate} onClick={() => void create()}>
                {creating ? "Creating…" : "Create worker"}
              </button>
            )}
          </footer>
        </section>

        {/* Live preview + sandbox */}
        <aside className="lp-wkc-side" aria-label="Live preview">
          <div className="lp-wkc-label">Live preview</div>
          <p className="lp-wkc-side-sub">How {previewName} appears in your sidebar</p>
          <div className="lp-wkc-preview">
            <LiveBotAvatar id={created?.id ?? previewName} name={previewName} size={22} />
            <span>
              <strong>{previewJob}</strong>
              <span>{previewName} · new</span>
            </span>
          </div>
          <div className="lp-wkc-label lp-wkc-sandbox-label">Sandbox test</div>
          <div className="lp-wkc-sandbox" aria-live="polite">
            {created && (sandbox.result || sandbox.error || sandbox.running) ? (
              <div className="lp-wkc-sandbox-note">
                {sandbox.ranPrompt ? <p style={{ margin: "0 0 8px", color: "var(--lp-ink)" }}>You: {sandbox.ranPrompt}</p> : null}
                {sandbox.running ? <p style={{ margin: 0 }} role="status">{previewName} is planning… nothing runs.</p> : null}
                {sandbox.error ? <p className="lrh-error" role="alert">{sandbox.error}</p> : null}
                {sandbox.result && !sandbox.running ? <RehearsalStepsRow result={sandbox.result} /> : null}
              </div>
            ) : (
              <p className="lp-wkc-sandbox-note">
                {created
                  ? `${previewName} is ready. Send a test message: you'll see each step it would take and where it would ask you. It's a dry run, so nothing is sent; the model use is billed like a normal run.`
                  : "The sandbox opens once the worker is created. Nothing here is sent anywhere before then."}
              </p>
            )}
          </div>
          {created ? (
            <form className="lp-wkc-try" onSubmit={(event) => { event.preventDefault(); void sandbox.run(); }}>
              <input aria-label={`Test message for ${previewName}`} placeholder="Try a message" value={sandbox.prompt} maxLength={2000}
                onChange={(event) => sandbox.setPrompt(event.target.value)} disabled={sandbox.running}
                style={{ flex: 1, minWidth: 0, border: 0, background: "transparent", font: "inherit", color: "var(--lp-ink)", outline: "none" }} />
              <button type="submit" className="lp-wkc-try-go" aria-label="Rehearse this message" disabled={sandbox.running || !sandbox.prompt.trim()}
                style={{ border: 0, cursor: "pointer" }}>↑</button>
            </form>
          ) : (
            <div className="lp-wkc-try" aria-disabled="true">
              <span>Try a message</span>
              <span className="lp-wkc-try-go" aria-hidden="true">↑</span>
            </div>
          )}
          {created ? (
            <Link className="lp-wkc-muted" style={{ display: "block", marginTop: 8, fontSize: 12 }} href={`/p/${product.slug}/agents/${encodeURIComponent(created.id)}`}>
              Open {previewName} for a real chat
            </Link>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
