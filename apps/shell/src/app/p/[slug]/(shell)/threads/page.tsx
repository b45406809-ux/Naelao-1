"use client";

// Sessions across the space's bots (Live plan LPSessions / MSessions): search pill, bot chips,
// one card with SESSION · OUTCOME · COST · TIME grouped Today / Yesterday / Earlier. Each row
// carries its bot's colour avatar (or a pair for a group chat) and "Bot · role" underneath.
//
// Outcome: "Waiting on you" when the thread's chat session has an approval parked, otherwise the
// thread status. Threads carry no per-thread credit total, so COST shows "—".

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast, Toast } from "@naelao/ui";
import { GroupThreadMark } from "@/lib/botAvatar";
import { useProduct } from "@/lib/product-context";
import { botChatHref } from "@/lib/bot-routes";
import { botColor, initialOf } from "@/lib/bot-color";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { createThread, listApprovals, listProjects, listThreads, startSession, type Project, type ThreadSummary } from "@/lib/api";
import { liveDayBucket, liveTime } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import "@/app/live-lists.css";

function Avatar({ id, name, size = 28 }: { id: string; name: string | null | undefined; size?: number }) {
  return (
    <span
      className="lpl-av"
      aria-hidden="true"
      style={{ width: size, height: size, background: botColor(id).hex, fontSize: Math.max(10, Math.round(size * 0.43)) }}
    >
      {initialOf(name)}
    </span>
  );
}

function isGroupThread(t: ThreadSummary): boolean {
  return (t.group_project_ids?.length ?? 0) > 1 || (t.bot_group_members?.length ?? 0) > 1;
}

function threadBotId(t: ThreadSummary): string | null {
  return t.viewer_group_bot_ids?.[0] ?? t.group_host_bot_id ?? t.project_id ?? null;
}

export default function ThreadsPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const router = useRouter();
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [bots, setBots] = React.useState<Project[]>([]);
  const [waitingSessions, setWaitingSessions] = React.useState<Set<string>>(new Set());
  const [loading, setLoading] = React.useState(true);
  const [creating, setCreating] = React.useState(false);
  const [query, setQuery] = React.useState("");
  // "all" | "waiting" | "groups" | a bot (project) id
  const [filter, setFilter] = React.useState<string>("all");

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  React.useEffect(() => {
    if (!creds) return;
    void listThreads(activeSpaceId, creds)
      .then(setThreads)
      .catch(() => show("Couldn't load threads"))
      .finally(() => setLoading(false));
    listProjects(activeSpaceId, creds)
      .then((items) => setBots(items.filter((p) => p.status !== "archived")))
      .catch(() => setBots([]));
    listApprovals(activeSpaceId, creds)
      .then((items) => setWaitingSessions(new Set(items.map((a) => a.session_id))))
      .catch(() => setWaitingSessions(new Set()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function handleNewThread() {
    if (!creds) return;
    setCreating(true);
    try {
      const created = await createThread(activeSpaceId, creds, { title: "New thread" });
      // Link a real chat session immediately (same as the assistant's own thread.create op);
      // otherwise the thread has no session_id and reads back as "Session not found".
      const started = await startSession(activeSpaceId, creds, "New thread", created.id).catch(() => null);
      window.dispatchEvent(new CustomEvent("naelao:session-created", { detail: { spaceId: activeSpaceId, sessionId: started?.id ?? null, threadId: created.id } }));
      router.push(created.viewer_group_bot_ids?.[0] || created.project_id
        ? botChatHref(product.slug, created.viewer_group_bot_ids?.[0] ?? created.project_id!, created.id)
        : `/p/${product.slug}/threads/${encodeURIComponent(created.id)}`);
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to create thread");
      setCreating(false);
    }
  }

  const botById = new Map(bots.map((b) => [b.id, b]));
  const isWaiting = (t: ThreadSummary) => Boolean(t.session_id && waitingSessions.has(t.session_id));
  // Bot chips: only bots that actually have sessions here, most active first.
  const botCounts = new Map<string, number>();
  for (const t of threads) {
    const id = threadBotId(t);
    if (id) botCounts.set(id, (botCounts.get(id) ?? 0) + 1);
  }
  const chipBots = [...botCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([id]) => ({ id, name: botById.get(id)?.name ?? threads.find((t) => threadBotId(t) === id)?.bot_group_members?.find((m) => m.bot_id === id)?.bot_name ?? "Bot" }));

  const needle = query.trim().toLowerCase();
  const visible = threads.filter((t) => {
    if (filter === "groups" && !isGroupThread(t)) return false;
    if (filter === "waiting" && !isWaiting(t)) return false;
    if (filter !== "all" && filter !== "groups" && filter !== "waiting") {
      const ids = [threadBotId(t), ...(t.group_project_ids ?? []), ...(t.bot_group_members ?? []).map((m) => m.bot_id)];
      if (!ids.includes(filter)) return false;
    }
    return !needle || (t.title ?? "Untitled thread").toLowerCase().includes(needle);
  });
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((t) => liveDayBucket(t.updated_at || t.created_at) === label) }))
    .filter((group) => group.items.length > 0);
  const waitingCount = threads.filter(isWaiting).length;

  return (
    <div className="lpl-page">
      <div className="lpl-inner">
        <header className="lpl-head">
          <h1>Sessions</h1>
          <span className="lpl-head-sub">Every conversation with your crew</span>
          <div className="lpl-head-right lpl-head-desktop">
            <button type="button" className="lpl-btn lpl-btn-dark" onClick={handleNewThread} disabled={creating}>
              <LiveIcon name="plus" size={16} />
              {creating ? "Creating…" : "New Session"}
            </button>
          </div>
        </header>

        <div className="lpl-toolbar">
          <div className="lpl-search">
            <LiveIcon name="search" size={16} />
            <label htmlFor="lpl-thread-search" className="lpl-sr">
              Search sessions
            </label>
            <input
              id="lpl-thread-search"
              type="search"
              placeholder="Search sessions by title"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="lpl-chips" role="group" aria-label="Filter sessions">
            <button type="button" className="lpl-chip" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              All
            </button>
            {waitingCount > 0 ? (
              <button type="button" className="lpl-chip" aria-pressed={filter === "waiting"} onClick={() => setFilter("waiting")}>
                Waiting on you · {waitingCount}
              </button>
            ) : null}
            {chipBots.map((bot) => (
              <button key={bot.id} type="button" className="lpl-chip" aria-pressed={filter === bot.id} onClick={() => setFilter(bot.id)}>
                <Avatar id={bot.id} name={bot.name} size={16} />
                {bot.name}
              </button>
            ))}
            <button type="button" className="lpl-chip" aria-pressed={filter === "groups"} onClick={() => setFilter("groups")}>
              Groups
            </button>
          </div>
        </div>

        <section className="lpl-card lpl-table" aria-label="Sessions">
          {loading ? (
            <output className="lpl-empty">Loading…</output>
          ) : threads.length === 0 ? (
            <p className="lpl-empty">No threads yet.</p>
          ) : visible.length === 0 ? (
            <p className="lpl-empty">No sessions match that search.</p>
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
                  {group.items.map((t) => {
                    const botId = threadBotId(t);
                    const bot = botId ? botById.get(botId) : undefined;
                    const members = t.bot_group_members ?? [];
                    const group = isGroupThread(t);
                    const outcome = isWaiting(t)
                      ? { label: "Waiting on you", tone: "warn" }
                      : t.status === "active"
                        ? { label: "In progress", tone: "info" }
                        : t.status === "archived" || t.status === "closed"
                          ? { label: "Done", tone: "good" }
                          : { label: t.status ? t.status.charAt(0).toUpperCase() + t.status.slice(1) : "Open", tone: "muted" };
                    const time = liveTime(t.updated_at || t.created_at);
                    const sub = group
                      ? `Group · ${members.length || t.group_project_ids?.length || 2} bots`
                      : bot
                        ? `${bot.name}${bot.description ? ` · ${bot.description}` : ""}`
                        : "Space";
                    return (
                      <Link
                        key={t.id}
                        href={botId ? botChatHref(product.slug, botId, t.id) : `/p/${product.slug}/threads/${encodeURIComponent(t.id)}`}
                        className="lpl-cols lpl-row"
                      >
                        {group && members[0] && members[1] ? (
                          <span className="lpl-av-pair" aria-hidden="true">
                            <Avatar id={members[0].bot_id} name={members[0].bot_name ?? "Bot"} size={20} />
                            <Avatar id={members[1].bot_id} name={members[1].bot_name ?? "Bot"} size={20} />
                          </span>
                        ) : botId ? (
                          <Avatar id={botId} name={bot?.name ?? members[0]?.bot_name ?? t.title ?? "Session"} />
                        ) : (
                          <span className="lpl-av lpl-av-muted" style={{ width: 28, height: 28 }} aria-hidden="true">
                            <LiveIcon name="chat" size={14} />
                          </span>
                        )}
                        <span className="lpl-row-text">
                          <strong>
                            {t.title ?? "Untitled thread"}
                            <GroupThreadMark projectIds={t.group_project_ids} />
                          </strong>
                          <span className="lpl-row-sub">{sub}</span>
                          <span className="lpl-row-meta">
                            {outcome.label} · {time}
                          </span>
                        </span>
                        <span className="lpl-col-outcome">
                          <span className={`lpl-pill lpl-pill-${outcome.tone}`}>{outcome.label}</span>
                        </span>
                        <span className="lpl-cost lpl-right" title="Per-session cost isn't recorded yet">
                          —
                        </span>
                        <span className="lpl-time lpl-right">{time}</span>
                      </Link>
                    );
                  })}
                </div>
              ))}
            </>
          )}
        </section>
      </div>
      <Toast toast={toast} />
    </div>
  );
}
