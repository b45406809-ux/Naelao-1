"use client";

// Live plan UI — Discover. One page for everything a person can find and add: extensions, Spaces,
// Space templates, micro-apps, model benchmarks, bot templates, bots, worker templates and
// workers. It replaced the separate /extensions, /spaces and /agents pages (those routes forward
// here). The selected tab lives in `?tab=` so links and the browser's back button keep it.

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import "@/app/live-discover.css";
import { ExtensionsDiscover } from "@/components/discover/ExtensionsDiscover";
import { SpacesDiscover } from "@/components/discover/SpacesDiscover";
import { WorkersDiscover } from "@/components/discover/WorkersDiscover";
import { BotsDiscover, BotTemplatesDiscover, WorkerTemplatesDiscover } from "@/components/discover/DiscoverSections";

const DISCOVER_TABS = [
  { key: "extensions", label: "Extensions" },
  { key: "spaces", label: "Spaces" },
  { key: "space-templates", label: "Space templates" },
  { key: "micro-apps", label: "Micro-apps" },
  { key: "benchmarks", label: "Model benchmarks" },
  { key: "bot-templates", label: "Bot templates" },
  { key: "bots", label: "Bots" },
  { key: "worker-templates", label: "Worker templates" },
  { key: "workers", label: "Workers" },
] as const;
type DiscoverTab = (typeof DISCOVER_TABS)[number]["key"];

function isTab(value: string | null): value is DiscoverTab {
  return DISCOVER_TABS.some((tab) => tab.key === value);
}

export default function DiscoverPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get("tab");
  const tab: DiscoverTab = isTab(requested) ? requested : "extensions";

  const select = React.useCallback((next: DiscoverTab) => {
    const query = new URLSearchParams(window.location.search);
    if (next === "extensions") query.delete("tab");
    else query.set("tab", next);
    query.delete("installationId");
    const qs = query.toString();
    router.push(`${pathname}${qs ? `?${qs}` : ""}`);
  }, [pathname, router]);

  return (
    <div className="ldv-root">
      <div className="ldv-bar">
        <div className="ldv-bar-inner">
          <div>
            <h1 className="ldv-title">Discover</h1>
            <p className="ldv-sub">Extensions, Spaces, templates, micro-apps, benchmarks, bots and workers in one place.</p>
          </div>
          <div className="ldv-tabs" role="tablist" aria-label="Discover sections">
            {DISCOVER_TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                className="ldv-tab"
                aria-selected={tab === item.key}
                onClick={() => select(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="ldv-body" role="tabpanel" aria-label={DISCOVER_TABS.find((item) => item.key === tab)?.label}>
        {tab === "extensions" && <ExtensionsDiscover />}
        {tab === "spaces" && <SpacesDiscover view="spaces" />}
        {tab === "space-templates" && <SpacesDiscover view="templates" />}
        {tab === "micro-apps" && <ExtensionsDiscover microApps />}
        {tab === "benchmarks" && <SpacesDiscover view="benchmarks" />}
        {tab === "bot-templates" && <BotTemplatesDiscover onShowSpaceTemplates={() => select("space-templates")} />}
        {tab === "bots" && <BotsDiscover />}
        {tab === "worker-templates" && <WorkerTemplatesDiscover onShowWorkers={() => select("workers")} />}
        {tab === "workers" && <WorkersDiscover />}
      </div>
    </div>
  );
}
