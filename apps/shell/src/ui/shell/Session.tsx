"use client";

// One session: its bar, its canvas and its chat. Everything in the app that has a chat is drawn by this.

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/shell";
import * as React from "react";
import { useLiveTick } from "../live";
import { notifyBotListChanged } from "@/lib/bot-list-events";
import { createThread, listAgentDefinitions, listProjects, listThreads, setBotPaused, getThread, getSession, ApiError, type Message, type Project, type ThreadSummary } from "@/lib/api";
import { listSharedMembers, type SharedMember, type SharedProject } from "@/lib/api/shared-projects";
import { botColor } from "@/lib/bot-color";
import { chatKind, mentionNamesFor } from "@/lib/chat-kinds";
import { pauseNotice } from "@/lib/pause-notice";
import { BotTile, LetterAvatar, ProjectTile, botAccent } from "../avatar";
import { ChatPanel, type Speaker } from "../chat/ChatPanel";
import type { MentionTarget } from "../chat/mentions";
import { useChatEngine } from "../chat/useChatEngine";
import { Icon } from "../icons";
import { Button, IconButton, Note, plainError, useFeedback, useIsPhone } from "../kit";
import { panelsFor } from "../panels/registry";
import { InviteBots } from "../panels/bots/InviteBots";
import type { PanelId, PanelProps } from "../panels/registry";
import { hashSession } from "../sessions";
import { HelpersRunning } from "./HelpersRunning";
import { Canvas, CanvasControls, PhoneBar, useCanvas, type Accent } from "./Canvas";
import { SessionProviders, type SessionTools } from "./SessionContext";
import { useShell, useThreadStates } from "./ShellData";
import { SessionSkeleton, Shut, TODAY, isHash, onePerSchedule, opening, sessionName, threadPath } from "./session-common";

const titleFrom = (words: string) => { const line = words.replace(/\s+/g, " ").trim(); return line.length > 44 ? `${line.slice(0, 43).trimEnd()}…` : line || "New session"; };

/** A fresh session keeps its place on screen when its thread is made, so its first reply is not cut off. */
const mountedAs = new Map<string, string>();
const freshKeys = new Map<string, string>();
const freshKeyFor = (botId: string) => { let key = freshKeys.get(botId); if (!key) { key = `${botId}:new:${crypto.randomUUID()}`; freshKeys.set(botId, key); } return key; };

interface Group { members: Array<{ agentId: string; botName: string; projectId: string; projectName: string }>; names: Record<string, string>; rootProjectId?: string }

export function BotSession({ bot, threadId, hash, today, rest = [] }: { bot: Project; threadId?: string | undefined; hash?: string | undefined; today?: boolean; rest?: string[] }) {
  const { threadsReady } = useShell();
  const kind = hash ? `#${hash}` : today ? TODAY : "";
  const key = kind ? `${bot.id}:${kind}` : threadId ? mountedAs.get(threadId) ?? threadId : freshKeyFor(bot.id);
  if (!threadsReady) return <SessionSkeleton />;
  return <OpenBotSession key={key} mountKey={key} bot={bot} threadId={threadId} hash={hash} today={today} rest={rest} />;
}

function OpenBotSession({ mountKey, bot, threadId, hash, today, rest }: { mountKey: string; bot: Project; threadId?: string | undefined; hash?: string | undefined; today?: boolean | undefined; rest: string[] }) {
  const shell = useShell();
  const { spaceId, session, threads, href } = shell;
  const fixedTitle = hash ? `#${hash}` : today ? TODAY : null;
  // Which thread this is, decided once: it must not change under a running reply.
  const [first] = React.useState(() => fixedTitle ? threads.find((item) => item.project_id === bot.id && item.title === fixedTitle) ?? null : null);
  const [thread, setThread] = React.useState<ThreadSummary | null>(() => first ?? threads.find((item) => item.id === threadId) ?? null);
  const [missing, setMissing] = React.useState(false);
  const wanted = React.useRef(first?.id ?? threadId);
  const listed = React.useRef(Boolean(thread));
  // The list can be behind (who joined, for one), so the thread is read once on its own even when the list had it.
  React.useEffect(() => {
    if (!wanted.current) return;
    let stale = false;
    getThread(spaceId, wanted.current, session).then((next) => { if (!stale) setThread(next); }).catch(() => { if (!stale) setMissing((now) => now || !listed.current); });
    return () => { stale = true; };
  }, [spaceId, session]);
  const group = useOldGroup(thread);
  const [initial] = React.useState(() => { const words = opening.get(bot.id); if (!fixedTitle && !threadId) opening.delete(bot.id); return !fixedTitle && !threadId ? words : undefined; });
  const made = React.useCallback(async (words: string) => {
    const next = await createThread(spaceId, session, { project_id: bot.id, title: fixedTitle ?? titleFrom(words) });
    setThread(next);
    if (!fixedTitle) {
      mountedAs.set(next.id, mountKey);
      freshKeys.delete(bot.id);
      window.history.replaceState(null, "", href(threadPath(next, shell.spaceBot?.id)));
    }
    return next.id;
  }, [spaceId, session, bot.id, fixedTitle, mountKey, href, shell.spaceBot?.id]);
  if (missing) return <Shut title={t("gone.title")}>{t("gone.body")}</Shut>;
  if ((wanted.current && !thread) || group === "loading") return <SessionSkeleton />;
  return <SessionView bot={bot} thread={thread ?? undefined} createThread={wanted.current ? undefined : made} hash={hash} today={today} rest={rest} group={group} initial={initial} chatKey={wanted.current ?? mountKey} />;
}

/** Older threads that hold several bots still open, with each bot under its own name. */
function useOldGroup(thread: ThreadSummary | null): Group | undefined | "loading" {
  const { spaceId, session } = useShell();
  const members = thread?.bot_group_members?.filter((item) => item.status === "accepted");
  const ids = members?.length ? null : thread?.group_project_ids;
  const [group, setGroup] = React.useState<Group | undefined | "loading">(ids?.length ? "loading" : undefined);
  const idKey = ids?.join(",") ?? "";
  const memberKey = members?.map((item) => item.bot_id).join(",") ?? "";
  React.useEffect(() => {
    if (!thread) return;
    if (members?.length) {
      const names: Record<string, string> = {};
      const list = members.map((item) => { const agentId = item.agent_id ?? "", botName = item.bot_name ?? "Bot"; if (agentId) { names[agentId] = botName; names[agentId.replace(/^[^:]*:/, "")] = botName; } return { agentId, botName, projectId: item.bot_id, projectName: botName }; });
      setGroup({ members: list, names, ...(thread.group_host_bot_id ? { rootProjectId: thread.group_host_bot_id } : {}) });
      return;
    }
    if (!idKey) return;
    let stale = false;
    Promise.all([listProjects(spaceId, session, { includeSubspaces: true }), listAgentDefinitions(spaceId, session)]).then(([projects, agents]) => {
      if (stale) return;
      const names: Record<string, string> = {};
      const list = idKey.split(",").flatMap((id) => {
        const project = projects.find((item) => item.id === id);
        if (!project) return [];
        const agentId = project.default_agent_id ?? "";
        const botName = agents.find((item) => item.id === agentId || item.id === agentId.replace(/^[^:]*:/, ""))?.name ?? project.name;
        if (agentId) { names[agentId] = botName; names[agentId.replace(/^[^:]*:/, "")] = botName; }
        return [{ agentId, botName, projectId: id, projectName: project.name }];
      });
      setGroup({ members: list, names, rootProjectId: thread.project_id ?? idKey.split(",")[0]! });
    }).catch(() => { if (!stale) setGroup(undefined); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one lookup per thread.
  }, [thread?.id, idKey, memberKey]);
  return group;
}

function SessionView({ bot, thread, createThread: make, hash, today, rest, group, initial, chatKey }: { chatKey: string; bot: Project; thread?: ThreadSummary | undefined; createThread?: ((words: string) => Promise<string>) | undefined; hash?: string | undefined; today?: boolean | undefined; rest: string[]; group?: Group | undefined; initial?: { text: string; files?: File[] } | undefined }) {
  const shell = useShell();
  const { spaceId, session, threads, go, href, botById } = shell;
  const { say } = useFeedback();
  const isSpace = bot.role === "space";
  const info = hash ? hashSession(hash) : undefined;
  const name = isSpace ? st("shell.spaceBot") : bot.name;
  // Fixed for as long as this session is open: a thread made mid-chat must not reload it.
  const [ids] = React.useState({ sessionKey: chatKey, sessionId: thread?.session_id ?? undefined, threadId: thread?.id || undefined });
  const engine = useChatEngine({
    spaceId, session, ...ids, projectId: bot.id,
    createThread: make, group, ...(group || !thread ? {} : { chatKind: chatKind(thread), mentionNames: mentionNamesFor(bot, isSpace ? "Space bot" : null) }), initialMessage: initial?.files?.length ? undefined : initial?.text,
  });
  const canvasKey = hash ? `#${hash}` : bot.id;
  const canvas = useCanvas(canvasKey, isSpace ? "space" : "bot", hash === "dashboard" ? ["dashboard", "today", "worked", "finished"] : [info?.panel ?? (isSpace ? "tickets" : "brief")], isSpace ? "none" : botAccent(bot.id, bot.avatar_key).name as Accent);
  const face = (size: number) => <BotTile id={bot.id} name={name} avatarKey={bot.avatar_key} space={isSpace} size={size} />;
  const lead: Speaker = { name, color: botAccent(bot.id, bot.avatar_key).hex, face: face(30) };
  const mentions = React.useMemo<MentionTarget[]>(() => group?.members.map((item) => ({ name: item.botName, color: botAccent(item.projectId, botById(item.projectId)?.avatar_key) })) ?? [], [group, botById]);
  const speakerFor = group ? (message: Message): Speaker | undefined => {
    const bare = message.agent_id?.replace(/^[^:]*:/, "");
    const member = group.members.find((item) => item.agentId === message.agent_id || item.agentId.replace(/^[^:]*:/, "") === bare);
    return member && { name: member.botName, face: <BotTile id={member.projectId} name={member.botName} avatarKey={shell.botById(member.projectId)?.avatar_key} size={30} /> };
  } : undefined;

  // Files picked on the new session page go up first, then the words.
  const sent = React.useRef(!initial?.files?.length);
  const step = React.useRef<"files" | "words" | "done">("files");
  React.useEffect(() => {
    if (sent.current || engine.initializing) return;
    if (step.current === "files") { step.current = "words"; engine.setInput(initial!.text); void engine.attachFiles(initial!.files!); return; }
    if (step.current === "words" && !engine.uploading && engine.pendingUploads.length > 0) { step.current = "done"; sent.current = true; engine.submit(); }
  });

  // The person whose bot leads a session of several bots may bring in more.
  const leads = thread?.group_host_bot_id && thread.viewer_group_bot_ids?.includes(thread.group_host_bot_id);
  const [inviting, setInviting] = React.useState(false);
  const siblings = onePerSchedule(threads, thread?.id).filter((item) => item.project_id === bot.id && !(isSpace && item.title === TODAY)).slice(0, 8);
  const shown = thread && !siblings.some((item) => item.id === thread.id) && !hash && !today ? [thread, ...siblings.slice(0, 7)] : siblings;
  const strip: Strip[] = [
    ...(isSpace ? [{ key: "today", label: st("shell.today"), path: "tickets", on: Boolean(today) }] : []),
    ...(hash && !shown.some((item) => item.title === `#${hash}`) ? [{ key: hash, label: `#${hash}`, path: info?.path ?? hash, on: true }] : []),
    ...(!thread && !hash && !today ? [{ key: "new", label: st("shell.newSession"), path: "", on: true }] : []),
    ...shown.map((item) => ({ key: item.id, label: sessionName(item), path: threadPath(item, shell.spaceBot?.id), on: hash ? item.title === `#${hash}` : item.id === thread?.id && !today })),
  ];
  const paused = !isSpace && Boolean(bot.bot_paused);
  const unpause = () => setBotPaused(spaceId, bot.id, false, session).then(() => { window.dispatchEvent(new CustomEvent("naelao:session-created", { detail: { spaceId } })); say(t("t.backAtWork", { name })); }).catch((cause) => say(plainError(cause)));
  const waiting = shell.approvals.filter((item) => threads.find((other) => other.session_id === item.session_id)?.project_id === bot.id).length;
  // A run that stopped is not "nothing waiting": say so on its own chat.
  const stateOf = useThreadStates(React.useMemo(() => thread ? [thread] : [], [thread]));
  const status = paused ? st("shell.session.paused") : engine.isLoading ? st("shell.session.working") : thread && stateOf(thread) === "failed" ? st("shell.session.failed") : isSpace ? (shell.approvals.length ? st("shell.session.waiting", { count: shell.approvals.length }) : st("shell.session.nothingWaiting")) : waiting ? st("shell.session.waiting", { count: waiting }) : st("shell.ready");
  return (<>
    <SessionFrame engine={engine} canvas={canvas} title={name} status={status} icon={face(28)} strip={strip} newPath={isSpace ? "tickets/new" : `bots/${bot.id}/new`} startOn={hash || today ? "canvas" : "chat"}
      panelProps={{ bot, thread, rest }}
      chat={(open) => <ChatPanel engine={engine} spaceId={spaceId} session={session} projectId={bot.id} lead={lead} speakerFor={speakerFor} mentions={mentions} myName={shell.me?.display_name?.trim() || st("shell.you")} shared={Boolean(group)} supportContact={shell.manifest?.legal?.support_contact} onPlan={() => go("plan")}
        hello={st(info ? info.ask : today ? "shell.session.helloToday" : "shell.session.hello")}
        placeholder={today ? st("shell.session.askIdea") : info ? st("shell.session.askAbout", { name: info.name }) : st("shell.session.message", { name })}
        menu={[{ label: st("shell.session.model"), icon: "sliders", onSelect: () => open("model") }, Boolean(leads) && { label: st("shell.session.inviteBot"), icon: "hire", onSelect: () => setInviting(true) }]} />}
      note={paused ? <Note tone="warn"><span className="n-line">{thread ? pauseNotice({ paused: true, kind: chatKind(thread), botName: name }) : st("shell.session.isPaused", { name })}{bot.viewer_can_pause !== false && <Button size="small" tone="line" onClick={() => void unpause()}>{st("shell.session.unpause")}</Button>}</span></Note> : null}
      extra={!isSpace ? <IconButton icon="gear" label={st("shell.session.settings", { name })} className="n-desk" onClick={() => canvas.open("botset")} /> : null} href={href} />
    {inviting && thread && <InviteBots spaceId={spaceId} session={session} thread={thread} onClose={() => setInviting(false)} />}
  </>);
}

export function ProjectSession({ project, rest = [] }: { project: SharedProject; rest?: string[] }) {
  const { spaceId, session } = useShell();
  const [members, setMembers] = React.useState<SharedMember[] | null>(null);
  React.useEffect(() => { let stale = false; listSharedMembers(spaceId, session, project.id).then((next) => { if (!stale) setMembers(next.data); }).catch(() => { if (!stale) setMembers([]); }); return () => { stale = true; }; }, [spaceId, session, project.id, project.bot_ids?.length]);
  if (!project.thread_id) return <Shut title={t("closed.title")}>{t("closed.body")}</Shut>;
  if (!members) return <SessionSkeleton />;
  return <OpenProjectSession project={project} members={members} rest={rest} />;
}
function OpenProjectSession({ project, members, rest }: { project: SharedProject; members: SharedMember[]; rest: string[] }) {
  const shell = useShell();
  const { spaceId, session, go } = shell;
  const active = members.filter((item) => item.status === "active");
  const bots = active.filter((item) => item.principal_type === "bot");
  const botName = (id: string) => shell.botById(id)?.name ?? st("shell.bot");
  const leadId = bots.find((item) => item.role === "lead")?.principal_id ?? bots[0]?.principal_id;
  const engine = useChatEngine({ spaceId, session, sessionKey: project.thread_id!, sessionId: project.session_id ?? undefined, threadId: project.thread_id!, sharedProject: { id: project.id, hasBots: bots.length > 0 } });
  const canvas = useCanvas(`project:${project.id}`, "project", ["brief", "board"], botColor(project.id).name as Accent);
  const mentions = React.useMemo<MentionTarget[]>(() => (project.bot_ids ?? []).map((id) => ({ name: shell.botById(id)?.name ?? "", color: botAccent(id, shell.botById(id)?.avatar_key) })).filter((item) => item.name), [project.bot_ids, shell]);
  const speaker = (id: string, name: string): Speaker => ({ name, color: botAccent(id, shell.botById(id)?.avatar_key).hex, face: <BotTile id={id} name={name} avatarKey={shell.botById(id)?.avatar_key} size={30} /> });
  const lead: Speaker = leadId ? speaker(leadId, botName(leadId)) : { name: project.title, face: <ProjectTile id={project.id} size={30} /> };
  const people = active.length - bots.length;
  return (
    <SessionFrame engine={engine} canvas={canvas} title={project.title} status={`${st("shell.session.people", { count: people })}${bots.length ? `, ${bots.map((item) => botName(item.principal_id)).join(", ")}` : ""}`} icon={<ProjectTile id={project.id} size={28} />} startOn="chat" href={shell.href}
      strip={[{ key: "main", label: st("shell.session.main"), path: `shared-projects/${project.id}`, on: true }]} panelProps={{ project, rest }}
      extra={<><span className="n-line n-desk" style={{ gap: 0, flexWrap: "nowrap" }} aria-hidden="true">{active.slice(0, 4).map((item, index) => <span key={item.id} style={{ marginInlineStart: index ? -6 : 0 }}>{item.principal_type === "bot" ? <LetterAvatar name={botName(item.principal_id)} color={botAccent(item.principal_id, shell.botById(item.principal_id)?.avatar_key).hex} size={26} /> : <LetterAvatar name={item.principal_id === session.endUserId ? shell.firstName : st("shell.member")} size={26} />}</span>)}</span>
        <Button tone="card" className="n-desk" icon="hire" onClick={() => canvas.open("people")}>{st("shell.invite")}</Button></>}
      chat={(open) => <ChatPanel engine={engine} spaceId={spaceId} session={session} lead={lead} mentions={mentions} shared myName={shell.me?.display_name?.trim() || st("shell.you")} supportContact={shell.manifest?.legal?.support_contact} onPlan={() => go("plan")}
        speakerFor={(message) => { const name = (message.metadata as { bot_name?: string } | undefined)?.bot_name; const id = name && project.bot_ids?.find((item) => botName(item) === name); return name ? speaker(id || name, name) : undefined; }}
        hello={st(bots.length ? "shell.session.helloProject" : "shell.session.helloNoBots")} placeholder={st(bots.length ? "shell.session.messageMention" : "shell.session.messageProject")} menu={[{ label: st("shell.invitePerson"), icon: "people", onSelect: () => open("people") }]} />} />
  );
}

interface Strip { key: string; label: string; path: string; on: boolean }
function SessionFrame({ engine, canvas, title, status, icon, strip, newPath, extra, chat, note, panelProps, startOn, href }: { engine: ReturnType<typeof useChatEngine>; canvas: ReturnType<typeof useCanvas>; title: string; status: string; icon: React.ReactNode; strip: Strip[]; newPath?: string; extra?: React.ReactNode; chat: (open: (id: PanelId) => void) => React.ReactNode; note?: React.ReactNode; panelProps: Pick<PanelProps, "bot" | "project" | "thread" | "rest">; startOn: "chat" | "canvas"; href: (path: string) => string }) {
  const { spaceId, session, go } = useShell();
  const phone = useIsPhone();
  const { me, reloadThreads, reloadProjects, reloadApprovals } = useShell();
  const [view, setView] = React.useState(startOn);
  // Whether the reply now running did anything besides talk.
  const did = React.useRef(false);
  if (engine.isLoading && engine.planSteps.length > 0) did.current = true;
  const [worked, setWorked] = React.useState(0);
  const live = useLiveTick({ replying: engine.isLoading, shown: !phone || view === "canvas", onReplyEnd: () => {
    reloadThreads(); reloadProjects(); reloadApprovals();
    if (me) notifyBotListChanged({ spaceId, viewerId: session.endUserId });
    if (did.current) setWorked((n) => n + 1);
    did.current = false;
  } });
  const now = React.useRef({ engine, canvas });
  now.current = { engine, canvas };
  const tools = React.useMemo<SessionTools>(() => ({
    ask: (text) => { setView("chat"); now.current.engine.send(text); },
    draft: (text) => { setView("chat"); now.current.engine.setInput(text); window.setTimeout(() => document.querySelector<HTMLTextAreaElement>(".n-chat .msg-input")?.focus(), 0); },
    openPanel: (id: PanelId) => { now.current.canvas.open(id); setView("canvas"); window.setTimeout(() => document.querySelector(`[data-panel="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60); },
    showChat: () => setView("chat"),
  }), []);
  const { bot, project, thread, rest } = panelProps;
  const restKey = rest.join("/");
  const props = React.useMemo(() => ({ spaceId, session, bot, project, thread, rest: restKey ? restKey.split("/") : [] }), [spaceId, session, bot, project, thread, restKey]);
  const row = React.useRef<HTMLDivElement>(null);
  const on = strip.find((item) => item.on)?.key;
  React.useEffect(() => { row.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [on]);
  React.useEffect(() => { document.title = `${strip.find((item) => item.on)?.label ?? title} · ${title}`; });
  return (
    <SessionProviders tools={tools} engine={engine}>
      <header className="n-top">
        {phone && <IconButton icon="back" label={st("shell.session.allBots")} onClick={() => go("")} />}
        {icon}<div className="n-top-title"><strong>{title}</strong><span className="n-phone n-small n-grey" style={{ display: "block" }}>{status}</span></div>
        {phone && <span id="n-chat-head-slot" className="n-top-chat" />}
        <nav className="n-strip" aria-label={st("shell.palette.sessions")}><div className="n-seg" ref={row}>{strip.map((item) => <a key={item.key} href={item.path ? href(item.path) : "#"} aria-current={item.on ? "page" : undefined} onClick={(event) => { if (event.metaKey || event.ctrlKey) return; event.preventDefault(); if (item.path) go(item.path); }}>{item.label}</a>)}</div>{newPath && <IconButton icon="plus" label={st("shell.newSession")} onClick={() => go(newPath)} />}</nav>
        {extra}<CanvasControls canvas={canvas} />
      </header>
      {note && <div style={{ padding: "0 8px" }}>{note}</div>}
      {panelsFor(canvas.home).includes("helpers") && (phone ? view === "chat" || canvas.panels[0] !== "helpers" : !canvas.panels.includes("helpers")) && <HelpersRunning engine={engine} onWatch={() => tools.openPanel("helpers")} />}
      <Canvas canvas={canvas} chat={chat(tools.openPanel)} panelProps={props} view={view} live={live} worked={worked} />
      <PhoneBar canvas={canvas} view={view} setView={setView} waiting={engine.unattachedApprovals.length > 0} />
    </SessionProviders>
  );
}

/** A thread or an old conversation opened by its own address: find where it lives and open it there. */
export function ThreadByAddress({ threadId, sessionId }: { threadId?: string; sessionId?: string }) {
  const { spaceId, session, spaceBot, botById, go, threadsReady } = useShell();
  const [found, setFound] = React.useState<ThreadSummary | null | "gone" | "lost">(null);
  React.useEffect(() => {
    let stale = false;
    const look = threadId ? getThread(spaceId, threadId, session) : listThreads(spaceId, session, { sessionId: sessionId! }).then((items) => items.find((item) => item.project_id) ?? null);
    // An address whose session was deleted (or never was one) says so, not an empty chat with an error in it.
    const lost = () => getSession(spaceId, sessionId!, session).then(() => false, (error: unknown) => error instanceof ApiError && error.status === 404);
    look.catch(() => null).then(async (next) => { const answer = next ?? (sessionId && await lost() ? "lost" as const : "gone" as const); if (!stale) setFound(answer); });
    return () => { stale = true; };
  }, [spaceId, session, threadId, sessionId]);
  const home = typeof found === "object" && found ? found.viewer_group_bot_ids?.[0] ?? found.project_id : null;
  const bot = botById(home) ?? spaceBot;
  React.useEffect(() => { if (typeof found === "object" && found && !found.viewer_group_bot_ids?.length && found.project_id && spaceBot) go(threadPath(found, spaceBot.id)); }, [found, spaceBot, go]);
  if (!found || !threadsReady || !bot) return <SessionSkeleton />;
  if (found === "lost") return <Shut title={t("gone.title")}>{t("gone.body")}</Shut>;
  if (found === "gone") return sessionId ? <LooseSession sessionId={sessionId} bot={bot} /> : <Shut title={t("gone.title")}>{t("gone.body")}</Shut>;
  return <BotSession bot={bot} threadId={found.id} />;
}
/** Work that ran on its own before sessions had threads. */
function LooseSession({ sessionId, bot }: { sessionId: string; bot: Project }) {
  const thread = React.useMemo(() => ({ id: "", project_id: bot.id, session_id: sessionId, title: st("shell.session.earlier"), status: "active", thread_kind: "assistant", parent_thread_id: null, space_id: "", created_at: "", updated_at: "" }) as ThreadSummary, [bot.id, sessionId]);
  return <SessionView bot={bot} thread={thread} rest={[]} chatKey={sessionId} />;
}
