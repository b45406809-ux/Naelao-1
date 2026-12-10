"use client";

// Sessions (Live plan LPSessions / MSessions): every conversation, newest first, grouped
// Today / Yesterday / Earlier. Sessions are threads (owner request 2026-12-06): every bot's chats
// and every group chat are listed, each labelled with its bot or group, alongside assistant
// sessions that no bot thread owns. Built from the board: search pill + filter chips,
// one card with SESSION · OUTCOME · COST · TIME columns.
//
// Outcome is the session's own status, or "Waiting on you" when one of its runs has an approval
// parked (the space's approval inbox names the session). Sessions carry no per-session credit
// total, so the COST column shows "—" rather than an invented number.

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listApprovals, listProjects, listSessions, listThreads, type Project, type SessionSummary, type ThreadSummary } from "@/lib/api";
import { LiveProjectAvatar, liveDayBucket, liveTime } from "@/components/live/LivePage";
import { botChatHref } from "@/lib/bot-routes";
import { LiveIcon } from "@/components/live/icons";
import "@/app/live-lists.css";

type Kind = "sessions" | "waiting" | "groups" | "heartbeats";

interface Row {
  id: string;
  title: string;
  status: string;
  updated_at: string;
  sessionId: string | null;
  href: string;
  /** "bot" chats with one bot, "group" chats with several, "assistant" sessions belong to no bot. */
  kind: "bot" | "group" | "assistant" | "heartbeat";
  label: string;
  avatarId: string | null;
  avatarName: string;
  botIds: string[];
}

function isGroupThread(thread: ThreadSummary): boolean {
  return thread.thread_kind === "group"
    || (thread.bot_group_members?.length ?? 0) > 1
    || (thread.group_project_ids?.length ?? 0) > 1;
}

export default function SessionsPage() {
  const product = useProduct();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [sessions, setSessions] = React.useState<SessionSummary[]>([]);
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [botFilter, setBotFilter] = React.useState("");
  const [waitingIds, setWaitingIds] = React.useState<Set<string>>(new Set());
  const [loading, setLoading] = React.useState(true);
  // Ordinary vs heartbeat/cron-wake sessions — heartbeat sessions only surface in this filter and
  // the Heartbeats tab of an open conversation.
  const [kind, setKind] = React.useState<Kind>("sessions");
  // Client-side title filter over what the current filter loaded (content search needs a backend
  // route that doesn't exist yet).
  const [query, setQuery] = React.useState("");

  const refresh = React.useCallback(() => {
    if (!session) return;
    const creds = { sessionToken: session.session_token, endUserId: session.end_user_id };
    setLoading(true);
    const heartbeats = kind === "heartbeats";
    Promise.all([
      listSessions(activeSpaceId, creds, 100, heartbeats ? "heartbeat" : undefined).catch(() => [] as SessionSummary[]),
      heartbeats ? Promise.resolve([] as ThreadSummary[]) : listThreads(activeSpaceId, creds).catch(() => [] as ThreadSummary[]),
      listProjects(activeSpaceId, creds, { includeSubspaces: true }).catch(() => [] as Project[]),
    ])
      .then(([nextSessions, nextThreads, nextProjects]) => {
        setSessions(nextSessions);
        setThreads(nextThreads.filter((thread) => !thread.parent_thread_id && !thread.system_internal && thread.project_id));
        setProjects(nextProjects);
      })
      .finally(() => setLoading(false));
    listApprovals(activeSpaceId, creds)
      .then((items) => setWaitingIds(new Set(items.map((a) => a.session_id))))
      .catch(() => setWaitingIds(new Set()));
  }, [activeSpaceId, session, kind]);

  React.useEffect(() => {
    refresh();
  }, [refresh]);

  // Regaining focus re-fetches, so a session started elsewhere shows up without a reload.
  React.useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const projectsById = React.useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const projectName = React.useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects]);
  const rows = React.useMemo<Row[]>(() => {
    const out: Row[] = [];
    const threadSessionIds = new Set<string>();
    for (const thread of threads) {
      if (thread.session_id) threadSessionIds.add(thread.session_id);
      const group = isGroupThread(thread);
      const botIds = thread.bot_group_members?.map((member) => member.bot_id)
        ?? thread.group_project_ids
        ?? [thread.project_id!];
      const openAs = thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id!;
      const names = botIds.map((id) => projectName.get(id)
        ?? thread.bot_group_members?.find((member) => member.bot_id === id)?.bot_name
        ?? "Bot");
      out.push({
        id: thread.id,
        title: thread.title?.trim() || (group ? "Group chat" : "Untitled chat"),
        status: thread.status,
        updated_at: thread.updated_at,
        sessionId: thread.session_id,
        href: botChatHref(product.slug, openAs, thread.id),
        kind: group ? "group" : "bot",
        label: group ? `Group · ${names.join(", ")}` : `Bot · ${names[0]}`,
        avatarId: botIds[0] ?? null,
        avatarName: names[0] ?? "Bot",
        botIds,
      });
    }
    for (const item of sessions) {
      if (threadSessionIds.has(item.id)) continue;
      out.push({
        id: item.id,
        title: item.title ?? "Untitled conversation",
        status: item.status,
        updated_at: item.updated_at,
        sessionId: item.id,
        href: `/p/${product.slug}/sessions/${item.id}`,
        kind: kind === "heartbeats" ? "heartbeat" : "assistant",
        label: kind === "heartbeats" ? "Heartbeat · assistant" : "Assistant",
        avatarId: null,
        avatarName: "Assistant",
        botIds: [],
      });
    }
    return out.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
  }, [threads, sessions, projectName, product.slug, kind]);
  const botOptions = React.useMemo(() => {
    const ids = new Set(rows.flatMap((row) => row.botIds));
    return projects.filter((project) => ids.has(project.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, projects]);
  const isWaiting = (row: Row) => row.sessionId != null && waitingIds.has(row.sessionId);
  const waitingCount = rows.filter(isWaiting).length;

  const needle = query.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (kind !== "waiting" || isWaiting(row)) &&
      (kind !== "groups" || row.kind === "group") &&
      (!botFilter || row.botIds.includes(botFilter)) &&
      (!needle || row.title.toLowerCase().includes(needle) || row.label.toLowerCase().includes(needle))
  );
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((s) => liveDayBucket(s.updated_at) === label) }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="lpl-page">
      <div className="lpl-inner">
        <header className="lpl-head">
          <h1>Sessions</h1>
          <span className="lpl-head-sub">Every chat with your bots, groups and assistant</span>
          <div className="lpl-head-right lpl-head-desktop">
            <Link href={`/p/${product.slug}`} className="lpl-btn lpl-btn-dark">
              <LiveIcon name="plus" size={16} />
              New session
            </Link>
          </div>
        </header>

        <div className="lpl-toolbar">
          <div className="lpl-search">
            <LiveIcon name="search" size={16} />
            <label htmlFor="lpl-session-search" className="lpl-sr">
              Search sessions
            </label>
            <input
              id="lpl-session-search"
              type="search"
              placeholder="Search by title, bot or group"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="lpl-chips" role="group" aria-label="Session kind">
            {(
              [
                ["sessions", "All"],
                ["waiting", `Waiting on you${waitingCount ? ` · ${waitingCount}` : ""}`],
                ["groups", "Groups"],
                ["heartbeats", "Heartbeat sessions"],
              ] as Array<[Kind, string]>
            ).map(([key, label]) => (
              <button key={key} type="button" className="lpl-chip" aria-pressed={kind === key} onClick={() => setKind(key)}>
                {label}
              </button>
            ))}
          </div>
          {botOptions.length > 0 && kind !== "heartbeats" && (
            <label className="lpl-select">
              <span className="lpl-sr">Bot</span>
              <select value={botFilter} onChange={(event) => setBotFilter(event.target.value)}>
                <option value="">All bots</option>
                {botOptions.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </label>
          )}
        </div>

        <section className="lpl-card lpl-table" aria-label="Sessions">
          {loading ? (
            <output className="lpl-empty">Loading…</output>
          ) : visible.length === 0 ? (
            <p className="lpl-empty">
              {needle
                ? "No sessions match that search."
                : kind === "heartbeats"
                  ? "No heartbeat sessions yet. They appear once the assistant's scheduled wake-ups start running."
                  : kind === "waiting"
                    ? "Nothing is waiting on you."
                    : kind === "groups"
                    ? "No group chats yet."
                    : "No conversations yet. Start one with New session."}
            </p>
          ) : (
            <>
              <div className="lpl-cols lpl-thead" aria-hidden="true">
                <span />
                <span>SESSION</span>
                <span>OUTCOME</span>
                <span className="lpl-right">COST</span>
                <span className="lpl-right">TIME</span>
              </div>
              {groups.map((group) => (
                <div key={group.label}>
                  <div className="lpl-group lpl-label">{group.label}</div>
                  {group.items.map((s) => {
                    const outcome = outcomeOf(s.status, isWaiting(s));
                    return (
                      <Link key={`${s.kind}:${s.id}`} href={s.href} className="lpl-cols lpl-row">
                        {s.avatarId ? (
                          <span className={s.kind === "group" ? "lpl-av-stack" : undefined} aria-hidden="true">
                            <LiveProjectAvatar project={projectsById.get(s.avatarId)} id={s.avatarId} name={s.avatarName} size={28} />
                            {s.kind === "group" && s.botIds[1] && <LiveProjectAvatar project={projectsById.get(s.botIds[1])} id={s.botIds[1]} name={projectName.get(s.botIds[1]) ?? "Bot"} size={20} />}
                          </span>
                        ) : (
                          <span className="lpl-av lpl-av-muted" style={{ width: 28, height: 28 }} aria-hidden="true">
                            <LiveIcon name="chat" size={14} />
                          </span>
                        )}
                        <span className="lpl-row-text">
                          <strong>{s.title}</strong>
                          <span className="lpl-row-sub">{s.label}</span>
                          <span className="lpl-row-meta">
                            {outcome.label} · {liveTime(s.updated_at)}
                          </span>
                        </span>
                        <span className="lpl-col-outcome">
                          <span className={`lpl-pill lpl-pill-${outcome.tone}`}>{outcome.label}</span>
                        </span>
                        <span className="lpl-cost lpl-right" title="Per-session cost isn't recorded yet">
                          —
                        </span>
                        <span className="lpl-time lpl-right">{liveTime(s.updated_at)}</span>
                      </Link>
                    );
                  })}
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function outcomeOf(status: string | null | undefined, waiting: boolean): { label: string; tone: "good" | "warn" | "bad" | "info" | "muted" } {
  if (waiting) return { label: "Waiting on you", tone: "warn" };
  const value = (status ?? "").toLowerCase();
  if (value === "active" || value === "open" || value === "running") return { label: "In progress", tone: "info" };
  if (value.includes("fail") || value.includes("error")) return { label: "Failed", tone: "bad" };
  if (value.includes("stop") || value.includes("cancel")) return { label: "Stopped", tone: "muted" };
  if (value.includes("done") || value.includes("complete") || value.includes("closed") || value.includes("archiv")) return { label: "Done", tone: "good" };
  const text = value.replace(/[_-]+/g, " ").trim();
  return { label: text ? text.charAt(0).toUpperCase() + text.slice(1) : "Open", tone: "muted" };
}
