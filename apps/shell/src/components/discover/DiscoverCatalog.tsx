"use client";

// Discover (V1 board): the catalogue cards behind For you, Templates, Workflows and Skills.
// Every card is built from a real catalogue row — extension catalogue entries, published Space
// Templates, the Space's shared skills directory and worker archetypes. Fields the catalogue does
// not carry (fit reasons, which bots use an item, prices for extensions) are left out rather than
// invented; the "what it can touch" line comes from the entry's own declared access.

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getSkillsDirectory,
  inheritSkills,
  installSpaceSharedExtension,
  listArchetypes,
  listSpaceSharedExtensionApps,
  listSpaceSharedExtensionCatalog,
  listSpaceTemplates,
  type ArchetypePreset,
  type DirectorySkill,
  type SpaceSharedExtensionApp,
  type SpaceSharedExtensionCatalogEntry,
  type SpaceTemplateListing,
} from "@/lib/api";

export interface DiscoverCatalog {
  loading: boolean;
  error: boolean;
  apps: SpaceSharedExtensionApp[];
  /** Catalogue extensions not yet installed in this Space. */
  extensions: SpaceSharedExtensionCatalogEntry[];
  templates: SpaceTemplateListing[];
  /** null when the Space has no shared skills library (a real, distinct state). */
  skills: DirectorySkill[] | null;
  archetypes: ArchetypePreset[];
  refresh: () => void;
}

/** Loads everything the Discover cards need, each source independently (one failing source does
 *  not hide the others). */
export function useDiscoverCatalog(): DiscoverCatalog {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [state, setState] = React.useState<Omit<DiscoverCatalog, "refresh">>({
    loading: true, error: false, apps: [], extensions: [], templates: [], skills: null, archetypes: [],
  });
  const [attempt, setAttempt] = React.useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt drives explicit reloads.
  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    let live = true;
    setState((current) => ({ ...current, loading: true, error: false }));
    let failed = 0;
    const soft = <T,>(promise: Promise<T>, fallback: T) => promise.catch(() => { failed += 1; return fallback; });
    void Promise.all([
      soft(listSpaceSharedExtensionApps(activeSpaceId, creds).then((result) => result.apps), [] as SpaceSharedExtensionApp[]),
      soft(listSpaceSharedExtensionCatalog(activeSpaceId, creds).then((result) => result.extensions), [] as SpaceSharedExtensionCatalogEntry[]),
      soft(listSpaceTemplates(creds), [] as SpaceTemplateListing[]),
      soft(getSkillsDirectory(activeSpaceId, creds).then((result) => result?.skills ?? null), null as DirectorySkill[] | null),
      soft(listArchetypes(activeSpaceId, creds), [] as ArchetypePreset[]),
    ]).then(([apps, catalog, templates, skills, archetypes]) => {
      if (!live) return;
      const installed = new Set(apps.map((app) => app.extension_id));
      setState({
        loading: false,
        error: failed === 5,
        apps,
        extensions: catalog.filter((entry) => !installed.has(entry.id)),
        templates,
        skills,
        archetypes,
      });
    });
    return () => { live = false; };
  }, [activeSpaceId, creds?.sessionToken, attempt]);
  return { ...state, refresh: () => setAttempt((value) => value + 1) };
}

type Kind = "workflow" | "template" | "extension" | "skill" | "worker";

function DiscoverCard({
  kind, title, description, check, note, foot, children,
}: {
  kind: Kind;
  title: string;
  description?: string | null;
  /** A true statement about what the item touches or why it fits, shown with a green check. */
  check?: string | null;
  /** A neutral (not reassuring) statement, e.g. the folders an extension asks for. */
  note?: string | null;
  foot?: string | null;
  children?: React.ReactNode;
}) {
  return (
    <article className="ldv-card">
      <div className="ldv-card-top">
        <span className="ldv-kind">{kind === "worker" ? "WORKER" : kind.toUpperCase()}</span>
      </div>
      <h3 className="ldv-card-title">{title}</h3>
      {description ? <p className="ldv-card-desc">{description}</p> : null}
      {check ? (
        <p className="ldv-card-check">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {check}
        </p>
      ) : null}
      {note ? <p className="ldv-card-note">{note}</p> : null}
      <div className="ldv-card-foot">
        <span className="ldv-card-cost">{foot}</span>
        <span className="ldv-card-actions">{children}</span>
      </div>
    </article>
  );
}

function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase();
  return !q || fields.some((field) => field?.toLowerCase().includes(q));
}

function touchOf(entry: SpaceSharedExtensionCatalogEntry): { check: string | null; note: string | null } {
  const folders = entry.requested_shared_filesystem;
  const deps = entry.dependencies ?? [];
  const depText = deps.length ? `Needs ${deps.map((dep) => dep.extensionId).join(", ")} first` : null;
  if (!folders.length) return { check: depText ? `No shared-folder access · ${depText}` : "No shared-folder access", note: null };
  return {
    check: null,
    note: `Asks for ${folders.map((grant) => `${grant.path} (${grant.access === "READ" ? "read" : "read and write"})`).join(", ")}${depText ? ` · ${depText}` : ""}`,
  };
}

function priceOf(template: SpaceTemplateListing): string {
  if (template.price_cents === 0) return `Free · by ${template.author_name}`;
  const amount = `$${(template.price_cents / 100).toFixed(2)}`;
  return `${amount}${template.pricing_model && template.pricing_model !== "one_time" ? ` · ${template.pricing_model.replace(/_/g, " ")}` : ""} · by ${template.author_name}`;
}

function ExtensionCard({ entry, onOpen, onInstalled }: { entry: SpaceSharedExtensionCatalogEntry; onOpen: (tab: string) => void; onInstalled: () => void }) {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const { check, note } = touchOf(entry);
  // A first-party entry asking for no folders installs in one step; anything signed or asking for
  // access goes through the package review on the Extensions tab.
  const direct = !entry.version && entry.requested_shared_filesystem.length === 0;
  async function install() {
    if (!creds) return;
    setBusy(true); setError(null);
    try { await installSpaceSharedExtension(activeSpaceId, entry.id, creds, []); onInstalled(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not install."); }
    finally { setBusy(false); }
  }
  return (
    <DiscoverCard
      kind="extension"
      title={entry.name}
      description={entry.version
        ? `Signed release ${entry.version}${entry.publisher_id ? ` from ${entry.publisher_id}` : ""}. Its app and storage stay isolated to this Space.`
        : "A first-party extension for this Space. Its app and storage stay isolated to this Space."}
      check={check}
      note={error ?? note}
      foot={entry.version ? "Signed package" : "First-party"}
    >
      <button type="button" className="ldv-btn" onClick={() => onOpen("extensions")}>Preview</button>
      {direct
        ? <button type="button" className="ldv-btn ldv-btn-dark" disabled={busy} onClick={() => void install()} aria-label={`Install ${entry.name}`}>{busy ? "Installing…" : "Install"}</button>
        : <button type="button" className="ldv-btn ldv-btn-dark" onClick={() => onOpen("extensions")} aria-label={`Review ${entry.name}`}>Review</button>}
    </DiscoverCard>
  );
}

function TemplateCard({ template, onUse, onOpen }: { template: SpaceTemplateListing; onUse: (id: string) => void; onOpen: (tab: string) => void }) {
  const extensions = template.requirements?.extensions.length ?? 0;
  const signIns = template.requirements?.credentials.filter((item) => item.required).length ?? 0;
  const parts = [
    extensions ? `${extensions} extension${extensions === 1 ? "" : "s"}` : null,
    signIns ? `${signIns} required sign-in${signIns === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <DiscoverCard
      kind="template"
      title={template.name}
      description={template.description}
      note={parts.length ? `Sets up ${parts.join(" and ")}` : null}
      foot={priceOf(template)}
    >
      <button type="button" className="ldv-btn" onClick={() => onOpen("space-templates")}>Preview</button>
      {template.price_cents === 0
        ? <button type="button" className="ldv-btn ldv-btn-dark" onClick={() => onUse(template.id)} aria-label={`Use template ${template.name}`}>Use template</button>
        : null}
    </DiscoverCard>
  );
}

function SkillCard({ skill, onTaught }: { skill: DirectorySkill; onTaught: () => void }) {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function teach() {
    if (!creds) return;
    setBusy(true); setError(null);
    try { await inheritSkills(activeSpaceId, creds, [skill.name]); onTaught(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not add this skill."); }
    finally { setBusy(false); }
  }
  return (
    <DiscoverCard
      kind="skill"
      title={skill.name}
      description={skill.description}
      check={skill.installed ? "Already in this Space" : null}
      note={error ?? (skill.domain ? `Domain · ${skill.domain}` : null)}
      foot={`Version ${skill.version}${skill.requires_tier > 0 ? ` · needs tier ${skill.requires_tier}` : ""}`}
    >
      {skill.installed
        ? <button type="button" className="ldv-btn" disabled>Added</button>
        : <button type="button" className="ldv-btn ldv-btn-dark" disabled={busy} onClick={() => void teach()} aria-label={`Teach ${skill.name}`}>{busy ? "Adding…" : "Teach"}</button>}
    </DiscoverCard>
  );
}

function WorkerTemplateCard({ preset, onUse }: { preset: ArchetypePreset; onUse: () => void }) {
  return (
    <DiscoverCard
      kind="worker"
      title={preset.label}
      description={preset.description}
      foot={`${preset.allowedScripts.length} tool${preset.allowedScripts.length === 1 ? "" : "s"}`}
    >
      <button type="button" className="ldv-btn ldv-btn-dark" onClick={onUse}>Use</button>
    </DiscoverCard>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="ldv-empty">{children}</p>;
}

function CatalogState({ catalog }: { catalog: DiscoverCatalog }) {
  if (catalog.loading) return <p className="ldv-empty" role="status">Loading…</p>;
  if (catalog.error) return <div className="ldv-empty" role="alert">Couldn’t load the catalogue. <button type="button" className="ldv-btn" onClick={catalog.refresh}>Retry</button></div>;
  return null;
}

export interface DiscoverActions {
  query: string;
  open: (tab: string, extra?: Record<string, string>) => void;
}

export function ForYouDiscover({ catalog, query, open }: { catalog: DiscoverCatalog } & DiscoverActions) {
  const state = <CatalogState catalog={catalog} />;
  if (catalog.loading || catalog.error) return state;
  const extensions = catalog.extensions.filter((entry) => matches(query, entry.name, entry.id, entry.publisher_id));
  const templates = catalog.templates.filter((template) => matches(query, template.name, template.description, template.author_name));
  const skills = (catalog.skills ?? []).filter((skill) => !skill.installed && matches(query, skill.name, skill.description, skill.domain));
  // Interleave the sources so the first row shows a bit of everything, like the board.
  const cards: React.ReactNode[] = [];
  const longest = Math.max(extensions.length, templates.length, skills.length);
  for (let index = 0; index < longest; index++) {
    const template = templates[index];
    const extension = extensions[index];
    const skill = skills[index];
    if (template) cards.push(<TemplateCard key={`t:${template.id}`} template={template} onOpen={open} onUse={(id) => open("space-templates", { template: id })} />);
    if (extension) cards.push(<ExtensionCard key={`e:${extension.id}`} entry={extension} onOpen={open} onInstalled={catalog.refresh} />);
    if (skill) cards.push(<SkillCard key={`s:${skill.name}`} skill={skill} onTaught={catalog.refresh} />);
  }
  if (!cards.length) {
    return <Empty>{query.trim() ? `Nothing matches “${query.trim()}”.` : "Nothing new to add right now. Everything published for this Space is already in it."}</Empty>;
  }
  return <div className="ldv-grid">{cards}</div>;
}

export function SkillsDiscover({ catalog, query }: { catalog: DiscoverCatalog } & DiscoverActions) {
  const state = <CatalogState catalog={catalog} />;
  if (catalog.loading || catalog.error) return state;
  if (catalog.skills === null) return <Empty>This Space has no shared skills library yet. Skills appear here when its Space Template ships one.</Empty>;
  const skills = catalog.skills.filter((skill) => matches(query, skill.name, skill.description, skill.domain));
  if (!skills.length) return <Empty>{query.trim() ? `No skills match “${query.trim()}”.` : "No skills are published for this Space yet."}</Empty>;
  return <div className="ldv-grid">{skills.map((skill) => <SkillCard key={skill.name} skill={skill} onTaught={catalog.refresh} />)}</div>;
}

export function WorkerTemplateCards({ catalog, query, open }: { catalog: DiscoverCatalog } & DiscoverActions) {
  const presets = catalog.archetypes.filter((preset) => matches(query, preset.label, preset.description));
  if (catalog.loading || !presets.length) return null;
  return (
    <section className="ldv-section" aria-labelledby="ldv-worker-templates">
      <h2 id="ldv-worker-templates" className="ldv-section-title">Worker templates</h2>
      <div className="ldv-grid">{presets.map((preset) => <WorkerTemplateCard key={preset.role} preset={preset} onUse={() => open("workers")} />)}</div>
    </section>
  );
}

export function WorkflowsDiscover() {
  const product = useProduct();
  return (
    <div className="ldv-grid">
      <DiscoverCard
        kind="workflow"
        title="Build a routine"
        description="Give a bot a job that runs on a schedule, such as a daily stock count or a weekly report."
        foot="Uses the bot's own apps and limits"
      >
        <Link className="ldv-btn ldv-btn-dark" href={`/p/${product.slug}/workflows`}>Open Workflows</Link>
      </DiscoverCard>
      <p className="ldv-empty ldv-empty-inline">No workflow templates are published yet. When they are, they’ll be listed here with what each one touches.</p>
    </div>
  );
}
