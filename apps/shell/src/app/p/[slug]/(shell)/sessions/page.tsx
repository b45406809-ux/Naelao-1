"use client";

// Every conversation with the assistant, newest first. The sidebar shows the most recent few and
// links here for the rest.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listSessions, type SessionSummary } from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import "@/app/live-pages-core-lists.css";
import {
  LiveCard,
  LiveChips,
  LivePage,
  LivePageHeader,
  LivePill,
  LiveSearch,
  liveDayBucket,
  liveTime,
  type LiveTone,
} from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";

export default function SessionsPage() {
  const product = useProduct();
  const router = useRouter();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [sessions, setSessions] = React.useState<SessionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  // Ordinary vs heartbeat/cron-wake sessions — the only two places heartbeat sessions are meant
  // to surface are this filter tab and the Heartbeats sidebar tab in an open conversation.
  const [tab, setTab] = React.useState<"sessions" | "heartbeats">("sessions");
  // Instant client-side title filter over whatever the current tab already loaded. Real content
  // search (matching a keyword inside a session's own messages, not just its title) needs a
  // backend route this pass didn't add — deliberately scoped down; documented as a real, separate
  // follow-up rather than silently dropped.
  const [query, setQuery] = React.useState("");

  const refresh = React.useCallback(() => {
    if (!session) return;
    setLoading(true);
    listSessions(activeSpaceId, { sessionToken: session.session_token, endUserId: session.end_user_id }, 100, tab === "heartbeats" ? "heartbeat" : undefined)
      .then(setSessions)
      .catch(() => setSessions([]))
      .finally(() => setLoading(false));
  }, [activeSpaceId, session, tab]);

  React.useEffect(() => {
    refresh();
  }, [refresh]);

  // Regaining focus (tab switch, browser back) re-fetches — a session started elsewhere while
  // this tab was in the background should show up without a manual reload.
  React.useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const filtered = query.trim()
    ? sessions.filter((s) => (s.title ?? "Untitled conversation").toLowerCase().includes(query.trim().toLowerCase()))
    : sessions;

  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: filtered.filter((s) => liveDayBucket(s.updated_at) === label) }))
    .filter((group) => group.items.length > 0);

  return (
    <LivePage className="lp-sessions">
      <LivePageHeader
        title="Sessions"
        sub="Your conversations with the assistant."
        actions={
          <button type="button" className="lp-btn lp-btn-primary" onClick={() => router.push(`/p/${product.slug}`)}>
            <LiveIcon name="plus" size={16} />
            New session
          </button>
        }
      />

      <div className="lp-toolbar">
        <LiveSearch label="Search sessions" placeholder="Search by title…" value={query} onChange={setQuery} />
        <LiveChips
          label="Session kind"
          value={tab}
          onChange={setTab}
          options={[
            { key: "sessions", label: "Sessions" },
            { key: "heartbeats", label: "Heartbeat sessions" },
          ]}
        />
      </div>

      <LiveCard className="lp-cl-table-card">
        {loading ? (
          <output className="lp-empty">Loading…</output>
        ) : filtered.length === 0 ? (
          <p className="lp-empty">
            {query.trim()
              ? "No sessions match that search."
              : tab === "heartbeats"
                ? "No heartbeat sessions yet — these appear once the assistant's own scheduled/cron wake-ups start running."
                : "No conversations yet — start one from Home."}
          </p>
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
                {group.items.map((s) => (
                  <Link key={s.id} href={`/p/${product.slug}/sessions/${s.id}`} className="lp-row lp-cl-session-cols">
                    <span className="lp-cl-icon" aria-hidden="true"><LiveIcon name="chat" size={16} /></span>
                    <span className="lp-row-text">
                      <strong>{s.title ?? "Untitled conversation"}</strong>
                      <span>{relativeTime(s.updated_at)}</span>
                    </span>
                    <span className="lp-cl-status">
                      <LivePill tone={sessionTone(s.status)}>{statusLabel(s.status)}</LivePill>
                    </span>
                    <span className="lp-row-time lp-cl-right">{liveTime(s.updated_at)}</span>
                  </Link>
                ))}
              </div>
            ))}
          </>
        )}
      </LiveCard>
    </LivePage>
  );
}

function statusLabel(status: string | null | undefined): string {
  const value = (status ?? "").replace(/[_-]+/g, " ").trim();
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "Open";
}

function sessionTone(status: string | null | undefined): LiveTone {
  const value = (status ?? "").toLowerCase();
  if (value === "active" || value === "open" || value === "running") return "good";
  if (value.includes("wait") || value.includes("pending") || value.includes("approval")) return "warn";
  if (value.includes("fail") || value.includes("error")) return "bad";
  return "muted";
}
