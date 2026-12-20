"use client";

// Discover → Bots, Bot templates and Worker templates. Small read-only directories over data the
// Shell already loads elsewhere (projects = bots, archetype presets = worker templates). Bot
// templates have no published catalog yet, so that view says so and points at the two real ways to
// start a bot.

import * as React from "react";
import { DiscoverNav } from "@/components/discover/DiscoverNav";
import Link from "next/link";
import "@/app/live-content.css";
import { LivePage, LivePageHeader, LiveBotAvatar } from "@/components/live/LivePage";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listArchetypes, listProjects, type ArchetypePreset, type Project } from "@/lib/api";
import { memberScopedSpaceId } from "@/lib/space-scope";
import { botHref } from "@/lib/bot-routes";
import { botColor } from "@/lib/bot-color";
import { relativeTime } from "@/lib/relativeTime";

function useLoad<T>(load: (() => Promise<T>) | null): { data: T | null; error: boolean; retry: () => void } {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` is rebuilt every render; attempt and the caller's key drive reloads.
  React.useEffect(() => {
    if (!load) return;
    let live = true;
    setError(false);
    load()
      .then((value) => { if (live) setData(value); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [attempt, load === null]);
  return { data, error, retry: () => setAttempt((value) => value + 1) };
}

function LoadState({ error, retry, loading }: { error: boolean; retry: () => void; loading: boolean }) {
  if (error) return <div className="lp-alert" role="alert">Couldn’t load this list. <button type="button" className="lc-pill-btn lc-sm" onClick={retry}>Retry</button></div>;
  if (loading) return <p className="lp-empty" role="status">Loading…</p>;
  return null;
}

export function BotsDiscover() {
  const product = useProduct();
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const { data, error, retry } = useLoad<Project[]>(creds ? () => listProjects(activeSpaceId, creds) : null);
  const bots = (data ?? []).filter((project) => project.status !== "archived");
  return (
    <LivePage className="lc-page">
      <LivePageHeader
        title="Bots"
        sub="Every bot in this space"
        actions={<Link className="lc-pill-btn lc-dark" href={`/p/${product.slug}/projects/all`}>Hire a bot</Link>}
      />
      <DiscoverNav />
      <LoadState error={error} retry={retry} loading={!data && !error} />
      {data && (bots.length === 0 ? <p className="lp-empty">No bots yet. Hire one to give it a job.</p> : (
        <div className="lc-tile-grid">
          {bots.map((bot) => (
            <div key={bot.id} className="lc-tile" style={{ background: `rgba(${botColor(bot.id).rgb},0.06)` }}>
              <LiveBotAvatar id={bot.id} name={bot.name} size={36} />
              <strong>{bot.name}</strong>
              <span className="lc-tile-desc">
                {bot.role === "space" ? "Space bot" : bot.description?.trim() || "Bot"}
                {bot.bot_paused ? " · Paused" : ""}
              </span>
              <span className="lc-tile-foot">
                <span>{bot.last_activity_at ? `Active ${relativeTime(bot.last_activity_at)}` : "No activity yet"}</span>
                <Link className="lc-pill-btn lc-sm" href={botHref(product.slug, bot.id)} aria-label={`Open ${bot.name}`}>Open</Link>
              </span>
            </div>
          ))}
        </div>
      ))}
    </LivePage>
  );
}

export function BotTemplatesDiscover({ onShowSpaceTemplates }: { onShowSpaceTemplates: () => void }) {
  const product = useProduct();
  return (
    <LivePage className="lc-page">
      <LivePageHeader title="Bot templates" sub="Ready-made bots for common jobs" />
      <DiscoverNav />
      <div className="lc-tile-grid">
        <div className="lc-tile">
          <strong>Describe the job</strong>
          <span className="lc-tile-desc">Write what the bot should do. It drafts its own plan and asks for the apps it needs.</span>
          <span className="lc-tile-foot">
            <span>Hire a bot</span>
            <Link className="lc-pill-btn lc-dark lc-sm" href={`/p/${product.slug}/projects/all`}>Start</Link>
          </span>
        </div>
        <div className="lc-tile">
          <strong>Start from a Space template</strong>
          <span className="lc-tile-desc">Space templates come with their bots, workflows and extensions already set up.</span>
          <span className="lc-tile-foot">
            <span>Space templates</span>
            <button type="button" className="lc-pill-btn lc-sm" onClick={onShowSpaceTemplates}>Browse</button>
          </span>
        </div>
      </div>
      <p className="lp-note">No single-bot templates are published yet. When they are, they’ll be listed here.</p>
    </LivePage>
  );
}

export function WorkerTemplatesDiscover({ onShowWorkers }: { onShowWorkers: () => void }) {
  const creds = useSessionCredentials();
  const { activeSpaceId, memberSpaceIds } = useActiveSpace();
  const scopedSpaceId = memberScopedSpaceId(activeSpaceId, memberSpaceIds);
  const { data, error, retry } = useLoad<ArchetypePreset[]>(creds && scopedSpaceId ? () => listArchetypes(scopedSpaceId, creds) : null);
  return (
    <LivePage className="lc-page">
      <LivePageHeader
        title="Worker templates"
        sub="Starting roles for the helpers your bots hand work to"
        actions={<button type="button" className="lc-pill-btn lc-dark" onClick={onShowWorkers}>Create a worker</button>}
      />
      <DiscoverNav />
      <LoadState error={error} retry={retry} loading={!data && !error} />
      {data && (data.length === 0 ? <p className="lp-empty">No worker templates in this space yet.</p> : (
        <div className="lc-tile-grid">
          {data.map((preset) => (
            <div key={preset.role} className="lc-tile">
              <span className="lc-tile-icon" aria-hidden="true" style={{ background: botColor(preset.role).hex }}>{preset.label.slice(0, 1).toUpperCase()}</span>
              <strong>{preset.label}</strong>
              <span className="lc-tile-desc">{preset.description}</span>
              <span className="lc-tile-foot">
                <span>{preset.allowedScripts.length} tool{preset.allowedScripts.length === 1 ? "" : "s"}</span>
                <button type="button" className="lc-pill-btn lc-sm" onClick={onShowWorkers}>Use</button>
              </span>
            </div>
          ))}
        </div>
      ))}
    </LivePage>
  );
}
