"use client";

// The way around: Space bot, then every bot and project with its latest sessions. On a phone this is the home screen.

import * as React from "react";
import type { Project, ThreadSummary } from "@/lib/api";
import type { SharedProject } from "@/lib/api/shared-projects";
import { t } from "@/lib/i18n/screens/shell";
import { botColor } from "@/lib/bot-color";
import { getSpaceUsage } from "@/lib/usage-api";
import { botAccent, BotTile, LetterAvatar, LogoTile, ProjectTile, type Presence } from "../avatar";
import { Icon } from "../icons";
import { Bar, IconButton, Ring, useDismiss, useLoad } from "../kit";
import { parseRoute } from "../sessions";
import { TODAY, onePerSchedule, sessionName, threadPath } from "./session-common";
import { useShell, useThreadStates, type ThreadState } from "./ShellData";

type Entry = { kind: "bot"; id: string; at: string; bot: Project } | { kind: "project"; id: string; at: string; project: SharedProject };
const OPEN_KEY = "naelao-open-rows";
const readOpen = (): Record<string, boolean> => { try { return JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? "{}") as Record<string, boolean>; } catch { return {}; } };

export function useSpaceUsage() {
  const { spaceId, session, plan } = useShell();
  const included = plan?.plan?.included_credits ?? 0;
  const { data } = useLoad(async () => included > 0 ? getSpaceUsage(spaceId, session, "month").catch(() => null) : null, [spaceId, included]);
  return included > 0 && data ? Math.min(100, Math.round((data.totals.cost_credits / included) * 100)) : null;
}

export function Sidebar({ collapsed, onCollapse, onSearch }: { collapsed: boolean; onCollapse: (next: boolean) => void; onSearch: () => void }) {
  const shell = useShell();
  const { bots, projects, spaceBot, threads, approvals, liveRuns, route, go, href } = shell;
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => setOpen(readOpen()), []);
  const flip = (id: string, to: boolean) => setOpen((now) => { const next = { ...now, [id]: to }; try { window.localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* kept for this page only */ } return next; });
  const view = parseRoute(route);
  const activeBot = view.kind === "bot" ? view.botId : view.kind === "thread" ? threads.find((item) => item.id === view.threadId)?.project_id ?? null : null;
  const activeProject = view.kind === "project" ? view.projectId : null;
  const onSpace = view.kind === "space" || view.kind === "hash";

  const entries = React.useMemo<Entry[]>(() => [
    ...bots.map((bot): Entry => ({ kind: "bot", id: bot.id, at: bot.last_activity_at ?? bot.created_at, bot })),
    ...projects.filter((project) => project.status === "active").map((project): Entry => ({ kind: "project", id: project.id, at: threads.find((item) => item.id === project.thread_id)?.updated_at ?? project.created_at, project })),
  ].sort((a, b) => b.at.localeCompare(a.at)), [bots, projects, threads]);
  const latest = React.useCallback((botId: string) => onePerSchedule(threads).filter((item) => item.project_id === botId && item.title !== TODAY).slice(0, 3), [threads]);
  const isOpen = (id: string, index: number) => open[id] ?? index < 2;
  const visible = [...(spaceBot && open.space !== false ? latest(spaceBot.id) : []), ...entries.flatMap((entry, index) => entry.kind === "bot" && isOpen(entry.id, index) ? latest(entry.id) : [])];
  const stateOf = useThreadStates(collapsed ? [] : visible);
  const waitingFor = (botId: string) => approvals.filter((item) => threads.find((thread) => thread.session_id === item.session_id)?.project_id === botId).length;
  const presence = (bot: Project): Presence => waitingFor(bot.id) ? "you" : liveRuns[bot.id]?.running ? "working" : "idle";
  const waiting = approvals.length;
  const spaceLine = waiting ? t("shell.side.tickets", { count: waiting }) : t("shell.side.nothing");

  const link = (path: string) => ({ href: href(path), onClick: (event: React.MouseEvent) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); go(path); } });
  const sessionLink = (thread: ThreadSummary) => {
    const path = threadPath(thread, spaceBot?.id);
    const state: ThreadState = stateOf(thread);
    const here = route === `/${path}`;
    return <a key={thread.id} {...link(path)} aria-current={here ? "page" : undefined} className={state === "done" && !here ? "quiet" : ""}><Ring size={16} state={state === "you" ? "waiting" : state === "empty" ? "done" : state} /><span>{sessionName(thread)}</span><span className="n-sr">{state === "running" ? t("shell.side.running") : state === "failed" ? t("shell.side.failed") : state === "you" ? t("shell.side.needsYou") : ""}</span>{state === "you" && <span className="n-you" aria-hidden="true">{t("shell.side.you")}</span>}</a>;
  };
  const row = (options: { id: string; path: string; on: boolean; tile: React.ReactNode; title: string; sub: string; expanded: boolean; tint?: string; children: React.ReactNode }) => (
    <React.Fragment key={options.id}>
      <div className={`n-nav-row ${options.on ? "on" : ""}`} style={options.on && options.tint ? { "--row-tint": options.tint } as React.CSSProperties : undefined}>
        <a className="n-nav-main" {...link(options.path)} aria-current={options.on ? "true" : undefined}>{options.tile}<span className="n-nav-text"><strong>{options.title}</strong><span>{options.sub}</span></span></a>
        <button type="button" className="n-icon" aria-label={t(options.expanded ? "shell.side.hideSessions" : "shell.side.showSessions", { name: options.title })} aria-expanded={options.expanded} onClick={() => flip(options.id, !options.expanded)}><Icon name={options.expanded ? "chevronDown" : "chevronRight"} /></button>
      </div>
      {options.expanded && <div className="n-nav-list">{options.children}</div>}
    </React.Fragment>);

  if (collapsed) return (
    <nav className="n-side rail" aria-label="Naelao">
      <button type="button" className="n-rail" aria-label={t("shell.side.open")} title={t("shell.side.open")} onClick={() => onCollapse(false)}><LogoTile size={26} /></button>
      <IconButton dark icon="plus" label={t("shell.newSession")} onClick={() => go("new")} style={{ width: 32, height: 32, margin: "6px 0" }} />
      <button type="button" className="n-rail" aria-label={t("shell.search")} title={t("shell.search")} onClick={onSearch}><Icon name="search" /></button>
      <div className="n-side-scroll">
        <a className={`n-rail ${onSpace ? "on" : ""}`} {...link("tickets")} aria-label={t("shell.side.spaceBot", { status: spaceLine })} title={t("shell.spaceBot")}><LogoTile size={24} />{waiting > 0 && <i className="n-presence you" style={{ insetInlineEnd: 6, bottom: 6 }} />}</a>
        {entries.map((entry) => entry.kind === "bot"
          ? <a key={entry.id} className={`n-rail ${activeBot === entry.id ? "on" : ""}`} {...link(`bots/${entry.id}`)} aria-label={entry.bot.name} title={entry.bot.name}><BotTile id={entry.id} name={entry.bot.name} avatarKey={entry.bot.avatar_key} presence={presence(entry.bot) === "idle" ? undefined : presence(entry.bot)} /></a>
          : <a key={entry.id} className={`n-rail ${activeProject === entry.id ? "on" : ""}`} {...link(`shared-projects/${entry.id}`)} aria-label={entry.project.title} title={entry.project.title}><ProjectTile id={entry.id} /></a>)}
      </div>
    </nav>);

  return (
    <nav className="n-side" aria-label="Naelao">
      <div className="n-side-top"><a className="n-brand" {...link("")}><LogoTile size={26} />naelao</a><IconButton dark icon="plus" label={t("shell.newSession")} onClick={() => go("new")} /><IconButton icon="sidebar" label={t("shell.side.fold")} className="n-desk" onClick={() => onCollapse(true)} /></div>
      <button type="button" className="n-side-search" onClick={onSearch}><Icon name="search" />{t("shell.search.placeholder")}<span className="n-kbd n-desk">⌘K</span></button>
      <div className="n-side-scroll">
        {spaceBot && row({ id: "space", path: "tickets", on: onSpace, tile: <LogoTile size={24} />, title: t("shell.spaceBot"), sub: spaceLine, expanded: open.space !== false,
          children: <>{latest(spaceBot.id).map(sessionLink)}<a className="quiet" {...link("tickets/new")}><Icon name="plus" /><span>{t("shell.newSession")}</span></a></> })}
        <div className="n-side-label"><span className="n-caps">{t("shell.palette.botsProjects")}</span><span className="n-grey n-small" style={{ marginInlineStart: 6, marginInlineEnd: "auto" }}>{entries.length || ""}</span><IconButton icon="plus" iconSize={14} label={t("shell.hireABot")} onClick={() => go("agents/new")} /><IconButton icon="newProject" iconSize={15} label={t("shell.side.newProject")} onClick={() => go("shared-projects/new")} /></div>
        {entries.length === 0 && <button type="button" className="n-btn soft" style={{ justifyContent: "flex-start" }} onClick={() => go("agents/new")}>{t("shell.side.firstBot")}</button>}
        {entries.map((entry, index) => {
          if (entry.kind === "project") return row({ id: entry.id, path: `shared-projects/${entry.id}`, on: activeProject === entry.id, tile: <ProjectTile id={entry.id} />, title: entry.project.title, tint: `rgba(var(--c-${botColor(entry.id).name}), .1)`,
            sub: [t("shell.project"), ...(entry.project.bot_ids ?? []).flatMap((id) => shell.botById(id)?.name ?? [])].join(" · ").replace(/ · /, " · "), expanded: isOpen(entry.id, index),
            children: <a {...link(`shared-projects/${entry.id}`)} aria-current={activeProject === entry.id ? "page" : undefined}><Ring state={threads.find((item) => item.id === entry.project.thread_id)?.session_id && liveRuns[entry.id]?.running ? "running" : "done"} /><span>{t("shell.session.main")}</span></a> });
          const { bot } = entry;
          const needs = waitingFor(bot.id);
          const running = liveRuns[bot.id];
          return row({ id: bot.id, path: `bots/${bot.id}`, on: activeBot === bot.id, tile: <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} presence={presence(bot)} />, title: bot.name, tint: `rgba(var(--c-${botAccent(bot.id, bot.avatar_key).name}), .1)`,
            sub: bot.bot_paused ? t("shell.session.paused") : needs ? t("shell.side.decide", { count: needs }) : running?.running ? running.steps.at(-1) ?? t("shell.side.working") : bot.description?.trim() || t("shell.ready"), expanded: isOpen(bot.id, index),
            children: <>{latest(bot.id).map(sessionLink)}<a className="quiet" {...link(`bots/${bot.id}/new`)}><Icon name="plus" /><span>{t("shell.newSession")}</span></a></> });
        })}
      </div>
      <SpaceCard />
    </nav>);
}

function SpaceCard() {
  const { space, spaces, switchSpace, plan, go } = useShell();
  const used = useSpaceUsage();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const jump = (path: string) => { setOpen(false); go(path); };
  if (!space) return null;
  return (
    <div ref={ref} style={{ flex: "none", position: "relative" }}>
      {open && <div className="n-menu" role="menu" style={{ insetInline: 0, bottom: "calc(100% + 6px)", minWidth: 0, maxHeight: "60dvh", overflowY: "auto" }}>
        {spaces.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === space.id} onClick={() => { setOpen(false); if (item.id !== space.id) switchSpace(item.id); }}><LetterAvatar name={item.name} size={22} color={item.id === space.id ? undefined : botColor(item.id).hex} /><span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>{item.id === space.id && <Icon name="check" size={14} />}</button>)}
        <hr style={{ border: 0, borderTop: "1px solid var(--line)", margin: 6 }} />
        <button type="button" role="menuitem" onClick={() => jump("spaces")}><Icon name="spaces" />{t("shell.side.allSpaces")}</button>
        <button type="button" role="menuitem" onClick={() => jump("members")}><Icon name="people" />{t("shell.side.members")}</button>
        <button type="button" role="menuitem" onClick={() => jump("plan")}><Icon name="card" />{t("shell.side.plan")}</button>
        <button type="button" role="menuitem" onClick={() => jump("settings")}><Icon name="gear" />{t("shell.side.settings")}</button>
        <button type="button" role="menuitem" onClick={() => jump("help")}><Icon name="help" />{t("shell.side.help")}</button>
      </div>}
      <button type="button" className="n-side-space" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="n-tile" style={{ width: 30, height: 30, borderRadius: 9, color: "#fff", fontSize: 13 }} aria-hidden="true">{space.name.trim()[0]?.toUpperCase()}</span>
        <span><strong>{space.name}</strong><small>{used === null ? plan?.plan?.name ? t("shell.side.planName", { plan: plan.plan.name }) : t(space.role === "owner" ? "shell.side.yourSpace" : "shell.member") : t("shell.side.used", { percent: used })}</small>{used !== null && <Bar thin value={used} color={used >= 60 ? "#C2551A" : undefined} label={t("shell.side.creditsUsed")} />}</span>
      </button>
    </div>);
}
