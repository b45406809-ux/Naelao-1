"use client";

// Hire a bot (boards LPCreate / MCreate). A bot is a Project: describing the job creates the
// Project through the existing create flow, then the remaining steps (plan, apps, limits, hello)
// open the real places where they happen. Installed Space Templates supply domain behaviour; the
// template list links to the Spaces template flow. "All Projects" keeps every existing bot reachable.

import * as React from "react";
import Link from "next/link";
import { Toast, useToast } from "@naelao/ui";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { PROJECT_KINDS, type ProjectKind } from "@naelao/agent-sdk";
import { botHref } from "@/lib/bot-routes";
import {
  listProjects,
  createProject,
  listSpaceTemplates,
  type Project,
  type SpaceTemplateListing,
} from "@/lib/api";

const STEPS = ["Describe the job", "Check its plan", "Give it apps", "Set its limits", "Say hello"] as const;

export default function ProjectsAllPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [templates, setTemplates] = React.useState<SpaceTemplateListing[] | null>(null);

  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [projectKind, setProjectKind] = React.useState<ProjectKind>("DualPane");
  const [creating, setCreating] = React.useState(false);
  const [hired, setHired] = React.useState<Project | null>(null);
  const nameRef = React.useRef<HTMLInputElement>(null);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    setLoadError(null);
    try {
      setProjects(await listProjects(activeSpaceId, creds));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Couldn't load projects");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    listSpaceTemplates(creds)
      .then((rows) => { if (!cancelled) setTemplates(rows); })
      .catch(() => { if (!cancelled) setTemplates([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  function startNew() {
    setHired(null);
    setName("");
    setDescription("");
    setProjectKind("DualPane");
    window.requestAnimationFrame(() => nameRef.current?.focus());
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!creds || !name.trim()) return;
    setCreating(true);
    try {
      const created = await createProject(activeSpaceId, creds, name.trim(), description.trim() || undefined, projectKind);
      setHired(created);
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setCreating(false);
    }
  }

  const currentStep = hired ? STEPS.length - 1 : 0;
  const previewName = (hired?.name ?? name.trim()) || "Your new bot";
  const previewId = hired?.id ?? (name.trim() || "new-bot");
  const previewColor = botColor(previewId);
  const others = projects.filter((p) => p.id !== hired?.id);

  return (
    <div
      className="page-view lp-page lp-hire"
      style={{ ["--lp-bot" as string]: previewColor.hex, ["--lp-bot-rgb" as string]: previewColor.rgb }}
    >
      <div className="lp-hire-inner">
        <header className="lp-bx-head">
          <h1>Hire a bot</h1>
          <span className="lp-bx-tagline">Step {currentStep + 1} of {STEPS.length}</span>
          <div className="lp-bx-actions">
            <Link className="lp-bx-btn" href={`/p/${product.slug}/bots`}>Cancel</Link>
          </div>
        </header>

        <div className="lp-hire-grid">
          <ol className="lp-hire-steps" aria-label="Hiring steps">
            {STEPS.map((label, index) => {
              const state = index < currentStep ? "done" : index === currentStep ? "current" : "todo";
              return (
                <li key={label} className={`lp-hire-step lp-hire-step-${state}`} aria-current={state === "current" ? "step" : undefined}>
                  <span className="lp-hire-step-dot" aria-hidden="true">{state === "done" ? "✓" : index + 1}</span>
                  {label}
                </li>
              );
            })}
          </ol>

          <section className="lp-bx-card lp-hire-main" aria-label={hired ? "Say hello" : "Describe the job"}>
            <div className="lp-hire-who">
              <LiveBotAvatar id={previewId} name={previewName} size={44} />
              <span>
                <strong>{previewName}</strong>
                <span>{(hired?.description ?? description.trim()) ? `“${hired?.description ?? description.trim()}”` : "Describe the job and it will draft its own plan in its first chat."}</span>
              </span>
            </div>

            {hired ? (
              <>
                <p className="lp-hire-lead">{hired.name} is hired. Finish setting it up where each step happens.</p>
                <div className="lp-hire-plan">
                  <Link className="lp-hire-row" href={botHref(product.slug, hired.id)}>
                    <span className="lp-hire-num">2</span>
                    <span className="lp-hire-row-text"><strong>Check its plan</strong><span>Ask it how it would do the job in its first chat</span></span>
                    <span aria-hidden="true">›</span>
                  </Link>
                  <Link className="lp-hire-row" href={`/p/${product.slug}/connectors`}>
                    <span className="lp-hire-num">3</span>
                    <span className="lp-hire-row-text"><strong>Give it apps</strong><span>Connect the apps it should work with</span></span>
                    <span aria-hidden="true">›</span>
                  </Link>
                  <Link className="lp-hire-row" href={botHref(product.slug, hired.id)}>
                    <span className="lp-hire-num">4</span>
                    <span className="lp-hire-row-text"><strong>Set its limits</strong><span>Budget, schedule and who can mention it</span></span>
                    <span aria-hidden="true">›</span>
                  </Link>
                </div>
                <div className="lp-hire-actions">
                  <button type="button" className="lp-bx-btn" onClick={startNew}>Hire another</button>
                  <Link className="lp-bx-btn lp-bx-btn-dark" href={botHref(product.slug, hired.id)}>
                    <LiveIcon name="chat" size={16} />
                    Say hello to {hired.name}
                  </Link>
                </div>
              </>
            ) : (
              <form className="lp-hire-form" onSubmit={handleCreate}>
                <label className="lp-bx-field">
                  Project name
                  <input ref={nameRef} aria-label="Project name" placeholder="Tess · Bookings" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
                </label>
                <label className="lp-bx-field">
                  Describe the job
                  <textarea rows={4} placeholder="Handle new booking requests and confirm them within the hour." value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
                </label>
                <label className="lp-bx-field">
                  Layout
                  <select aria-label="Project layout" value={projectKind} onChange={(e) => setProjectKind(e.target.value as ProjectKind)}>
                    {PROJECT_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                  </select>
                </label>
                <p className="lp-bx-muted">After you hire it, the bot drafts its plan in its first chat. You check the plan, give it apps and set its limits next.</p>
                <div className="lp-hire-actions">
                  <Link className="lp-bx-btn" href={`/p/${product.slug}/bots`}>Back</Link>
                  <button type="submit" className="lp-bx-btn lp-bx-btn-dark" disabled={creating || !name.trim() || !creds}>
                    {creating ? "Creating…" : "Create"}
                  </button>
                </div>
              </form>
            )}
          </section>

          <div className="lp-hire-side">
            <section className="lp-bx-card" aria-labelledby="hire-all-projects">
              <div className="lp-hire-side-head">
                <strong id="hire-all-projects">All Projects</strong>
                <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={startNew} disabled={loading || !!loadError}>
                  <LiveIcon name="plus" size={14} />
                  New Project
                </button>
              </div>
              {loading ? (
                <output className="lp-bx-muted">Loading…</output>
              ) : loadError ? (
                <div className="lp-bx-alert" role="alert">
                  <span>{loadError}</span>
                  <button type="button" className="lp-bx-btn lp-bx-btn-sm" onClick={() => void refresh()}>Retry</button>
                </div>
              ) : projects.length === 0 ? (
                <p className="lp-bx-muted">No projects yet. Your first bot will show here.</p>
              ) : (
                <div className="lp-hire-list">
                  {hired && (
                    <Link href={botHref(product.slug, hired.id)} className="lp-hire-bot">
                      <LiveBotAvatar id={hired.id} name={hired.name} size={24} />
                      <span>{hired.name}</span>
                      <small>new</small>
                    </Link>
                  )}
                  {others.map((p) => (
                    <Link key={p.id} href={botHref(product.slug, p.id)} className="lp-hire-bot">
                      <LiveBotAvatar id={p.id} name={p.name} size={24} />
                      <span>{p.name}</span>
                      <small>{p.bot_paused ? "Paused" : p.role === "space" ? "Space bot" : p.kind ?? "Project"}</small>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="lp-bx-card" aria-labelledby="hire-estimate">
              <strong id="hire-estimate" className="lp-hire-side-title">Estimate</strong>
              <p className="lp-bx-muted">
                Cost depends on the job. Once {hired ? hired.name : "the bot"} starts working, its real spend shows on its Budget and schedule card, and you can cap it there.
              </p>
              {hired && <Link className="lp-bx-link" href={botHref(product.slug, hired.id)}>Ask it for an estimate</Link>}
            </section>

            <section className="lp-bx-card" aria-labelledby="hire-templates">
              <strong id="hire-templates" className="lp-hire-side-title">Start from a template</strong>
              {templates === null ? (
                <output className="lp-bx-muted">Loading…</output>
              ) : templates.length === 0 ? (
                <p className="lp-bx-muted">No templates are published yet.</p>
              ) : (
                <div className="lp-hire-list">
                  {templates.slice(0, 4).map((t) => (
                    <Link key={t.id} className="lp-hire-template" href={`/p/${product.slug}/discover?tab=space-templates`}>
                      <LiveIcon name="compass" size={16} />
                      <span>{t.name}</span>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
      <Toast toast={toast} />
    </div>
  );
}
