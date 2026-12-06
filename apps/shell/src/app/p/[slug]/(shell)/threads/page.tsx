"use client";


import * as React from "react";
import { GroupThreadMark } from "@/lib/botAvatar";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast, Toast } from "@naelao/ui";
import "@/app/live-pages-core-lists.css";
import {
  LiveBotAvatar,
  LiveCard,
  LiveChips,
  LivePage,
  LivePageHeader,
  LivePill,
  LiveSearch,
  liveDayBucket,
  liveTime,
} from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { botChatHref } from "@/lib/bot-routes";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listThreads, createThread, startSession, type ThreadSummary } from "@/lib/api";

export default function ThreadsPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const router = useRouter();
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [creating, setCreating] = React.useState(false);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  React.useEffect(() => {
    if (!creds) return;
    void listThreads(activeSpaceId, creds)
      .then(setThreads)
      .catch(() => show("Couldn't load threads"))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function handleNewThread() {
    if (!creds) return;
    setCreating(true);
    try {
      const created = await createThread(activeSpaceId, creds, { title: "New thread" });
      // Link a real chat session immediately — the same pattern the assistant's own thread.create
      // op now uses (see project-coordination.ts) — otherwise this thread has no session_id and
      // reading it back reports "Session not found" until Chat's own lazy-mint fallback runs,
      // which never links back to this thread row at all.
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

  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<"all" | "groups">("all");
  const needle = query.trim().toLowerCase();
  const visible = threads.filter((t) => {
    if (filter === "groups" && !isGroupThread(t)) return false;
    return !needle || (t.title ?? "Untitled thread").toLowerCase().includes(needle);
  });
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((t) => liveDayBucket(t.updated_at || t.created_at) === label) }))
    .filter((group) => group.items.length > 0);

  return (
    <LivePage className="lp-threads">
      <LivePageHeader
        title="Sessions"
        sub="Every conversation across this space."
        actions={
          <button type="button" className="lp-btn lp-btn-primary" onClick={handleNewThread} disabled={creating}>
            <LiveIcon name="plus" size={16} />
            {creating ? "Creating…" : "New Session"}
          </button>
        }
      />

      <div className="lp-toolbar">
        <LiveSearch label="Search sessions" placeholder="Search sessions by title" value={query} onChange={setQuery} />
        <LiveChips
          label="Filter sessions"
          value={filter}
          onChange={setFilter}
          options={[
            { key: "all", label: "All" },
            { key: "groups", label: "Groups" },
          ]}
        />
      </div>

      <LiveCard className="lp-cl-table-card">
        {loading ? (
          <output className="lp-empty">Loading…</output>
        ) : threads.length === 0 ? (
          <p className="lp-empty">No threads yet.</p>
        ) : visible.length === 0 ? (
          <p className="lp-empty">No sessions match that search.</p>
        ) : (
          <>
            <div className="lp-table-head lp-cl-session-cols" aria-hidden="true">
              <span />
              <span>SESSION</span>
              <span>STATUS</span>
              <span className="lp-cl-right">TIME</span>
            </div>
            {groups.map((group) => (
              <div key={group.label} className="lp-list">
                <div className="lp-label lp-group-label">{group.label}</div>
                {group.items.map((t) => {
                  const botId = t.viewer_group_bot_ids?.[0] ?? t.group_host_bot_id ?? t.project_id ?? null;
                  const members = t.bot_group_members ?? [];
                  return (
                    <Link
                      key={t.id}
                      href={t.viewer_group_bot_ids?.[0] || t.group_host_bot_id || t.project_id
                        ? botChatHref(product.slug, t.viewer_group_bot_ids?.[0] ?? t.group_host_bot_id ?? t.project_id!, t.id)
                        : `/p/${product.slug}/threads/${encodeURIComponent(t.id)}`}
                      className="lp-row lp-cl-session-cols"
                    >
                      {members[0] && members[1] ? (
                        <span className="lp-group-avatar" aria-hidden="true">
                          <LiveBotAvatar id={members[0].bot_id} name={members[0].bot_name ?? "Bot"} size={18} />
                          <LiveBotAvatar id={members[1].bot_id} name={members[1].bot_name ?? "Bot"} size={18} />
                        </span>
                      ) : botId ? (
                        <LiveBotAvatar id={botId} name={members[0]?.bot_name ?? t.title ?? "Session"} />
                      ) : (
                        <span className="lp-cl-icon" aria-hidden="true"><LiveIcon name="chat" size={16} /></span>
                      )}
                      <span className="lp-row-text">
                        <strong>{t.title ?? "Untitled thread"}<GroupThreadMark projectIds={t.group_project_ids} /></strong>
                        <span>{isGroupThread(t) ? `Group chat · ${members.length || t.group_project_ids?.length || 2} bots` : new Date(t.created_at).toLocaleString()}</span>
                      </span>
                      <span className="lp-cl-status">
                        <LivePill tone={t.status === "active" ? "good" : "muted"}>{t.status}</LivePill>
                      </span>
                      <span className="lp-row-time lp-cl-right">{liveTime(t.updated_at || t.created_at)}</span>
                    </Link>
                  );
                })}
              </div>
            ))}
          </>
        )}
      </LiveCard>
      <Toast toast={toast} />
    </LivePage>
  );
}

function isGroupThread(t: ThreadSummary): boolean {
  return (t.group_project_ids?.length ?? 0) > 1 || (t.bot_group_members?.length ?? 0) > 1;
}
