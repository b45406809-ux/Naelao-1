"use client";

// Live plan UI — Discover (V1 board). One page for everything a person can find and add:
// For you, Templates, Workflows, Extensions and Skills, then the other sections the owner keeps in
// Discover (Spaces, Micro-apps, Model benchmarks, Bots, Workers) on the same tab row. It replaced
// the separate /extensions, /spaces and /agents pages (those routes forward here). The selected
// tab lives in `?tab=`; the earlier tab keys stay valid as aliases.

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import "@/app/live-discover.css";
import { ExtensionsDiscover } from "@/components/discover/ExtensionsDiscover";
import { SpacesDiscover } from "@/components/discover/SpacesDiscover";
import { WorkersDiscover } from "@/components/discover/WorkersDiscover";
import { BotsDiscover, BotTemplatesDiscover } from "@/components/discover/DiscoverSections";
import {
  ForYouDiscover,
  SkillsDiscover,
  WorkerTemplateCards,
  WorkflowsDiscover,
  useDiscoverCatalog,
} from "@/components/discover/DiscoverCatalog";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProduct } from "@/lib/product-context";
import { LiveIcon } from "@/components/live/icons";

const DISCOVER_TABS = [
  { key: "foryou", label: "For you" },
  { key: "templates", label: "Templates" },
  { key: "workflows", label: "Workflows" },
  { key: "extensions", label: "Extensions" },
  { key: "skills", label: "Skills" },
  { key: "spaces", label: "Spaces" },
  { key: "micro-apps", label: "Micro-apps" },
  { key: "benchmarks", label: "Model benchmarks" },
  { key: "bots", label: "Bots" },
  { key: "workers", label: "Workers" },
] as const;
type DiscoverTab = (typeof DISCOVER_TABS)[number]["key"];

/** Earlier tab keys (links, bookmarks, browser specs) map onto the V1 tabs. */
const TAB_ALIASES: Record<string, DiscoverTab> = {
  "space-templates": "templates",
  "bot-templates": "templates",
  "worker-templates": "templates",
};

function resolveTab(value: string | null): DiscoverTab {
  if (!value) return "foryou";
  if (DISCOVER_TABS.some((tab) => tab.key === value)) return value as DiscoverTab;
  return TAB_ALIASES[value] ?? "foryou";
}

export default function DiscoverPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const product = useProduct();
  const { activeSpaceName } = useActiveSpace();
  const requested = params.get("tab");
  const tab = resolveTab(requested);
  const [query, setQuery] = React.useState("");
  const catalog = useDiscoverCatalog();

  const open = React.useCallback((next: string, extra?: Record<string, string>) => {
    const search = new URLSearchParams(window.location.search);
    for (const key of ["tab", "installationId", "template", "import"]) search.delete(key);
    if (next !== "foryou") search.set("tab", next);
    for (const [key, value] of Object.entries(extra ?? {})) search.set(key, value);
    const qs = search.toString();
    router.push(`${pathname}${qs ? `?${qs}` : ""}`);
  }, [pathname, router]);

  const placeName = activeSpaceName?.trim() || product.product_name;
  const newWorkflows = catalog.workflows.filter((template) => !template.added_job_ids.length).length;
  const openCount = catalog.extensions.length + catalog.templates.length + newWorkflows + (catalog.skills ?? []).filter((skill) => !skill.installed).length;
  const heroSub = catalog.loading
    ? "Looking through what’s published for this Space…"
    : openCount
      ? `From the catalogue published for this Space: ${[
        catalog.templates.length ? `${catalog.templates.length} Space template${catalog.templates.length === 1 ? "" : "s"}` : null,
        newWorkflows ? `${newWorkflows} workflow${newWorkflows === 1 ? "" : "s"}` : null,
        catalog.extensions.length ? `${catalog.extensions.length} extension${catalog.extensions.length === 1 ? "" : "s"}` : null,
        (catalog.skills ?? []).some((skill) => !skill.installed) ? `${(catalog.skills ?? []).filter((skill) => !skill.installed).length} skill${(catalog.skills ?? []).filter((skill) => !skill.installed).length === 1 ? "" : "s"}` : null,
      ].filter(Boolean).join(", ")} you haven’t added yet.`
      : "Everything published for this Space is already in it.";
  const actions = { query, open };
  // The space-templates alias is the Space Template list itself (create a Space from a template,
  // template status). Bot and worker templates follow it on the Templates tab.
  const legacySpacesTemplates = requested === "space-templates";

  return (
    <div className="ldv-root">
      <div className="ldv-inner">
        <header className="ldv-head">
          <div className="ldv-head-text">
            <span className="ldv-eyebrow">Templates · Workflows · Extensions · Skills</span>
            <h1 className="ldv-title">Discover</h1>
          </div>
          <button type="button" className="ldv-btn ldv-btn-lg" onClick={() => open("extensions", { import: "1" })}>
            <LiveIcon name="plus" size={14} /> Import signed package
          </button>
        </header>

        <section className="ldv-hero" aria-label="Picked for you">
          <div className="ldv-hero-text">
            <h2>Picked for {placeName}</h2>
            <p>{heroSub}</p>
          </div>
          <label className="ldv-search">
            <LiveIcon name="search" size={14} />
            <span className="ldv-sr">Search Discover</span>
            <input
              type="search"
              placeholder="Search templates, workflows, skills…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="ldv-search-go" aria-hidden="true">↑</span>
          </label>
        </section>

        <div className="ldv-tabbar">
          <div className="ldv-seg" role="tablist" aria-label="Discover sections">
            {DISCOVER_TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                className="ldv-seg-tab"
                aria-selected={tab === item.key}
                onClick={() => open(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <span className="ldv-note">Every item shows what it can touch before you add it</span>
        </div>

        <div className="ldv-body" role="tabpanel" aria-label={DISCOVER_TABS.find((item) => item.key === tab)?.label}>
          {tab === "foryou" && <ForYouDiscover catalog={catalog} {...actions} />}
          {tab === "templates" && <>
            <SpacesDiscover view="templates" />
            {!legacySpacesTemplates && <WorkerTemplateCards catalog={catalog} {...actions} />}
            {!legacySpacesTemplates && <BotTemplatesDiscover onShowSpaceTemplates={() => open("space-templates")} />}
          </>}
          {tab === "workflows" && <WorkflowsDiscover catalog={catalog} {...actions} />}
          {tab === "extensions" && <ExtensionsDiscover embedded query={query} />}
          {tab === "skills" && <SkillsDiscover catalog={catalog} {...actions} />}
          {tab === "spaces" && <SpacesDiscover view="spaces" />}
          {tab === "micro-apps" && <ExtensionsDiscover microApps embedded query={query} />}
          {tab === "benchmarks" && <SpacesDiscover view="benchmarks" />}
          {tab === "bots" && <BotsDiscover />}
          {tab === "workers" && <WorkersDiscover />}
        </div>
      </div>
    </div>
  );
}
