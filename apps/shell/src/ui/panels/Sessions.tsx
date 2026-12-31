"use client";

import * as React from "react";
import { listSessions, type SessionSummary, type ThreadSummary } from "@/lib/api";
import { chatKind } from "@/lib/chat-kinds";
import { BotTile, ProjectTile } from "../avatar";
import { Button, Empty, Failed, Loading, PanelHead, Pill, Ring, Row, Rows, SearchField, Segment, Select, useLoad } from "../kit";
import { useShell, useThreadStates } from "../shell/ShellData";
import { byDay, sessionBots, shortTime } from "./bots/logic";
import type { PanelProps } from "./registry";

type Kind = "all" | "you" | "together" | "clients" | "auto";
const PAGE = 40;
interface Item { id: string; title: string; updated_at: string; path: string; bots: string[]; names: Record<string, string | undefined>; projectId?: string | undefined; label: string; kind: "own" | "together" | "clients"; thread: ThreadSummary | null; sessionId: string | null }

export default function Sessions({ spaceId, session, bot, small }: PanelProps) {
  const { threads, threadsReady, projects, botById, spaceBot, go, approvals } = useShell();
  const own = bot && bot.role !== "space" ? bot.id : null;
  const [kind, setKind] = React.useState<Kind>("all");
  const [search, setSearch] = React.useState("");
  const [botId, setBotId] = React.useState("");
  const [drawn, setDrawn] = React.useState(PAGE);
  // Conversations that never became a thread, such as old Space bot chats, are only in this list.
  const loose = useLoad(async () => own || small ? [] : await listSessions(spaceId, session, 100).catch((): SessionSummary[] => []), [spaceId, own, small]);
  const auto = useLoad(async () => kind === "auto" ? await listSessions(spaceId, session, 100, "heartbeat") : null, [spaceId, kind]);

  const items = React.useMemo<Item[]>(() => {
    const known = new Set(threads.map((thread) => thread.session_id));
    const nameOf = (id: string, given?: string) => { const found = botById(id); return found?.role === "space" ? "Space bot" : found?.name ?? given ?? "A bot"; };
    const fromThreads = threads.filter((thread) => !thread.system_internal).map((thread): Item => {
      const bots = sessionBots(thread), project = projects.find((one) => one.thread_id === thread.id), names = Object.fromEntries(bots.map((id) => [id, nameOf(id, thread.bot_group_members?.find((one) => one.bot_id === id)?.bot_name)]));
      const lead = thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id;
      const kindOf = project || bots.length > 1 ? "together" : chatKind(thread) === "customer" ? "clients" : "own";
      return {
        id: thread.id, title: thread.title?.trim() || "New session", updated_at: thread.updated_at || thread.created_at, bots, names, projectId: project?.id, kind: kindOf, thread, sessionId: thread.session_id,
        label: project ? `Project ${project.title}` : `${bots.map((id) => names[id]).join(", ") || "Space bot"}${kindOf === "clients" ? ", with a client" : ""}`,
        path: project ? `shared-projects/${project.id}` : !lead ? `threads/${thread.id}` : lead === spaceBot?.id ? `tickets/${thread.id}` : `bots/${lead}/chats/${thread.id}`,
      };
    });
    const others = (loose.data ?? []).filter((one) => !known.has(one.id)).map((one): Item => ({ id: one.id, title: one.title ?? "Older conversation", updated_at: one.updated_at, path: `sessions/${one.id}`, bots: [], names: {}, label: "Space bot", kind: "own", thread: null, sessionId: one.id }));
    return [...fromThreads, ...others].filter((item) => !own || item.bots.includes(own)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [threads, projects, loose.data, own, botById, spaceBot?.id]);

  const waits = (item: Item) => item.sessionId !== null && approvals.some((ask) => ask.session_id === item.sessionId);
  const needle = search.trim().toLowerCase();
  const found = items.filter((item) => (kind === "all" || (kind === "you" ? waits(item) : item.kind === kind)) && (!botId || item.bots.includes(botId)) && (!needle || `${item.title} ${item.label}`.toLowerCase().includes(needle)));
  const shown = found.slice(0, small ? 5 : drawn);
  const stateOf = useThreadStates(shown.slice(0, 15).flatMap((item) => item.thread ? [item.thread] : []));
  const newPath = own ? `bots/${own}/new` : "new";
  const row = (item: Item) => {
    const state = item.thread ? stateOf(item.thread) : "done", first = item.bots[0];
    return (
      <Row key={item.id} title={item.title} sub={small && own ? undefined : item.label} onOpen={() => go(item.path)}
        lead={small && own ? <Ring state={state === "you" || state === "empty" ? "waiting" : state} /> : item.projectId ? <ProjectTile id={item.projectId} size={30} /> : <BotTile id={first ?? "space"} name={(first && item.names[first]) || "Space bot"} avatarKey={botById(first)?.avatar_key} space={!first || first === spaceBot?.id} size={30} presence={state === "running" ? "working" : state === "you" ? "you" : undefined} />}>
        {waits(item) ? <Pill tone="orange">Needs you</Pill> : state === "failed" ? <Pill tone="red">Stopped</Pill> : state === "running" ? <Pill tone="green">Working</Pill> : null}
        <span className="n-small n-grey" style={{ marginInlineStart: 8 }}>{shortTime(item.updated_at)}</span>
      </Row>
    );
  };
  const waiting = items.filter(waits).length;
  const kinds: Array<{ value: Kind; label: string }> = [{ value: "all", label: "All" }, { value: "you", label: waiting ? `Needs you ${waiting}` : "Needs you" }, { value: "together", label: "Shared" }, ...(items.some((item) => item.kind === "clients") ? [{ value: "clients" as const, label: "Clients" }] : []), ...(own ? [] : [{ value: "auto" as const, label: "By itself" }])];
  const choices = [...new Set(items.flatMap((item) => item.bots))].map((id) => ({ id, name: items.find((item) => item.names[id])?.names[id] ?? "A bot" })).sort((a, b) => a.name.localeCompare(b.name));
  const empty = <Empty title={needle || botId ? "No session matches" : kind === "you" ? "Nothing is waiting on you" : kind === "together" ? "No shared sessions yet" : "No sessions yet"}>
    {!needle && !botId && kind === "all" && <><span>Every conversation shows up here.</span><Button tone="line" onClick={() => go(newPath)}>Start one</Button></>}
    {kind === "together" && !needle && !botId && <span>Sessions with several bots or people show up here.</span>}
  </Empty>;
  if (small) return <><PanelHead title="Sessions" />{!threadsReady ? <Loading /> : shown.length ? <Rows>{shown.map(row)}</Rows> : empty}</>;
  return (
    <div className="n-stack">
      <PanelHead title="Sessions"><Segment label="Which sessions" value={kind} options={kinds} onChange={(next) => { setKind(next); setDrawn(PAGE); }} /></PanelHead>
      {kind !== "auto" && items.length > 6 && <div className="n-line" style={{ flexWrap: "nowrap" }}><div style={{ flex: 1, minWidth: 0 }}><SearchField value={search} onChange={setSearch} placeholder="Search sessions" /></div>
        {!own && choices.length > 1 && <Select aria-label="Bot" value={botId} style={{ width: "auto", maxWidth: 150, minHeight: 38 }} onChange={(event) => setBotId(event.target.value)}><option value="">All bots</option>{choices.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select>}</div>}
      {kind === "auto" ? auto.error ? <Failed onRetry={() => void auto.reload()}>{auto.error}</Failed> : !auto.data ? <Loading /> : auto.data.length === 0 ? <Empty title="Nothing yet"><span>When the Space bot wakes up by itself to check on things, you can read here what it did.</span></Empty>
        : byDay(auto.data).map((day) => <Rows key={day.label} label={day.label}>{day.items.map((one) => <Row key={one.id} lead={<BotTile id="space" name="Space bot" space size={30} />} title={one.title ?? "Checked in"} onOpen={() => go(`sessions/${one.id}`)}><span className="n-small n-grey">{shortTime(one.updated_at)}</span></Row>)}</Rows>)
        : !threadsReady ? <Loading rows={5} /> : found.length === 0 ? empty : <div>{byDay(shown).map((day) => <Rows key={day.label} label={day.label}>{day.items.map(row)}</Rows>)}</div>}
      {kind !== "auto" && found.length > drawn && <span><Button tone="line" onClick={() => setDrawn(drawn + PAGE)}>Show more</Button></span>}
    </div>
  );
}
