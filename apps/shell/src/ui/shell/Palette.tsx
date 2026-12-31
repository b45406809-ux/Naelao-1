"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n/screens/shell";
import { composing } from "../chat/cards";
import { BotTile, ProjectTile } from "../avatar";
import { Icon } from "../icons";
import { HASH_SESSIONS } from "../sessions";
import { opening, sessionName, threadPath } from "./session-common";
import { useShell } from "./ShellData";

interface Item { key: string; lead: React.ReactNode; title: string; sub?: string; end?: React.ReactNode; run: () => void }

export function Palette({ onClose }: { onClose: () => void }) {
  const { go, bots, projects, threads, approvals, spaceBot, botById, manifest } = useShell();
  const [query, setQuery] = React.useState("");
  const [at, setAt] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { const before = document.activeElement as HTMLElement | null; return () => before?.focus?.(); }, []);
  const words = query.trim().toLowerCase().replace(/^#/, "");
  const has = (...texts: Array<string | null | undefined>) => !words || texts.some((text) => text?.toLowerCase().includes(words));
  const hidden = new Set(manifest?.ui?.hidden_core_items ?? []);
  const hashes = HASH_SESSIONS.filter((item) => !hidden.has(item.name) && !hidden.has(item.path) && has(item.name, t(item.about)));
  const leave = (path: string) => { onClose(); go(path); };
  const ask = (id: string, text: string) => { opening.set(id, { text }); leave(id === spaceBot?.id ? "tickets/new" : `bots/${id}/new`); };
  const question = query.trim();
  const sections: Array<{ label: string; items: Item[] }> = [
    { label: t("shell.palette.botsProjects"), items: words ? [
      ...bots.filter((bot) => has(bot.name, bot.description)).slice(0, 6).map((bot): Item => ({ key: bot.id, lead: <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} />, title: bot.name, sub: bot.description ?? t("shell.bot"), run: () => leave(`bots/${bot.id}`) })),
      ...projects.filter((project) => has(project.title)).slice(0, 4).map((project): Item => ({ key: project.id, lead: <ProjectTile id={project.id} />, title: project.title, sub: t("shell.project"), run: () => leave(`shared-projects/${project.id}`) })),
    ] : [] },
    { label: t("shell.palette.askABot"), items: question && !query.startsWith("#") ? [...(spaceBot ? [spaceBot] : []), ...bots.slice(0, 2)].map((bot): Item => ({ key: `ask:${bot.id}`, lead: <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} space={bot.role === "space"} />, title: t("shell.palette.ask", { bot: bot.role === "space" ? t("shell.spaceBot") : bot.name, question }), sub: t("shell.palette.starts"), run: () => ask(bot.id, question) })) : [] },
    { label: t(words ? "shell.palette.sessions" : "shell.palette.recent"), items: threads.filter((item) => has(item.title, botById(item.project_id)?.name)).slice(0, words ? 8 : 4).map((item): Item => ({ key: item.id, lead: <Icon name="chat" />, title: sessionName(item), sub: item.project_id === spaceBot?.id ? t("shell.spaceBot") : botById(item.project_id)?.name ?? t("shell.palette.session"), run: () => leave(threadPath(item, spaceBot?.id)) })) },
    { label: t("shell.palette.do"), items: ([
      approvals.length > 0 && { key: "do:approvals", lead: <Icon name="check" />, title: t("shell.palette.review", { count: approvals.length }), run: () => leave("approvals") },
      { key: "do:new", lead: <Icon name="plus" />, title: t("shell.palette.startSession"), run: () => leave("new") },
      { key: "do:hire", lead: <Icon name="hire" />, title: t("shell.palette.hire"), run: () => leave("agents/new") },
      { key: "do:project", lead: <Icon name="folder" />, title: t("shell.palette.startProject"), run: () => leave("shared-projects/new") },
      { key: "do:invite", lead: <Icon name="people" />, title: t("shell.invitePerson"), run: () => leave("members") },
    ] as Array<Item | false>).filter((item): item is Item => Boolean(item) && has((item as Item).title)) },
  ];
  const flat: Array<() => void> = [...hashes.map((item) => () => leave(item.path)), ...sections.flatMap((section) => section.items.map((item) => item.run))];
  React.useEffect(() => setAt(0), [query]);
  React.useEffect(() => { box.current?.querySelector('[data-on="true"]')?.scrollIntoView({ block: "nearest" }); }, [at]);
  const key = (event: React.KeyboardEvent) => {
    if (composing(event)) return;
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.key === "Enter" && !composing(event)) { event.preventDefault(); flat[at]?.(); return; }
    const inGrid = at < hashes.length;
    const step = event.key === "ArrowDown" ? (inGrid ? 4 : 1) : event.key === "ArrowUp" ? (inGrid && at >= 4 ? -4 : -1) : inGrid && !query && event.key === "ArrowRight" ? 1 : inGrid && !query && event.key === "ArrowLeft" ? -1 : 0;
    if (!step || flat.length === 0) return;
    event.preventDefault();
    setAt((now) => inGrid && now + step >= hashes.length && event.key === "ArrowDown" ? Math.min(hashes.length, flat.length - 1) : (now + step + flat.length) % flat.length);
  };
  let index = hashes.length - 1;
  return createPortal(
    <div className="n-scrim" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={box} className="n-palette" role="dialog" aria-modal="true" aria-label={t("shell.search")} onKeyDown={key}>
        <div className="n-palette-input"><Icon name="search" size={17} /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("shell.search.placeholder")} aria-label={t("shell.search.label")} /><button type="button" className="n-kbd" style={{ background: "none", minHeight: 24 }} onClick={onClose}>esc</button></div>
        {hashes.length > 0 && <><span className="n-caps">{t("shell.palette.hashSessions")}</span><div className="n-palette-grid">{hashes.map((item, position) => <button key={item.name} type="button" title={t(item.about)} data-on={position === at} onPointerMove={() => setAt(position)} onClick={() => leave(item.path)}><span className="n-grey">#</span>{item.name}</button>)}</div></>}
        {sections.map((section) => section.items.length > 0 && <React.Fragment key={section.label}><span className="n-caps">{section.label}</span>{section.items.map((item) => { const mine = ++index; return <button key={item.key} type="button" className="n-palette-row" data-on={mine === at} onPointerMove={() => setAt(mine)} onClick={item.run}>{item.lead}<span className="n-nav-text" style={{ flex: 1 }}><strong style={{ fontSize: 13, fontWeight: 500 }}>{item.title}</strong>{item.sub && <span>{item.sub}</span>}</span></button>; })}</React.Fragment>)}
        {flat.length === 0 && <p className="n-lead" style={{ padding: 16 }}>{t("shell.palette.none", { query })}</p>}
      </div>
    </div>, document.body);
}
