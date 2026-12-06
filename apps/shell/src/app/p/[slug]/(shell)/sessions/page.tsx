"use client";

// Sessions (Live plan LPSessions / MSessions): every conversation with the assistant, newest
// first, grouped Today / Yesterday / Earlier. Built from the board: search pill + filter chips,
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
import { listApprovals, listSessions, type SessionSummary } from "@/lib/api";
import { liveDayBucket, liveTime } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import "@/app/live-lists.css";

type Kind = "sessions" | "waiting" | "heartbeats";

export default function SessionsPage() {
  const product = useProduct();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [sessions, setSessions] = React.useState<SessionSummary[]>([]);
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
    listSessions(activeSpaceId, creds, 100, kind === "heartbeats" ? "heartbeat" : undefined)
      .then(setSessions)
      .catch(() => setSessions([]))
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

  const needle = query.trim().toLowerCase();
  const visible = sessions.filter(
    (s) =>
      (kind !== "waiting" || waitingIds.has(s.id)) &&
      (!needle || (s.title ?? "Untitled conversation").toLowerCase().includes(needle))
  );
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((s) => liveDayBucket(s.updated_at) === label) }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="lpl-page">
      <div className="lpl-inner">
        <header className="lpl-head">
          <h1>Sessions</h1>
          <span className="lpl-head-sub">Every conversation with your assistant</span>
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
              placeholder="Search sessions by title"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="lpl-chips" role="group" aria-label="Session kind">
            {(
              [
                ["sessions", "All"],
                ["waiting", `Waiting on you${waitingIds.size ? ` · ${waitingIds.size}` : ""}`],
                ["heartbeats", "Heartbeat sessions"],
              ] as Array<[Kind, string]>
            ).map(([key, label]) => (
              <button key={key} type="button" className="lpl-chip" aria-pressed={kind === key} onClick={() => setKind(key)}>
                {label}
              </button>
            ))}
          </div>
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
                    const outcome = outcomeOf(s.status, waitingIds.has(s.id));
                    return (
                      <Link key={s.id} href={`/p/${product.slug}/sessions/${s.id}`} className="lpl-cols lpl-row">
                        <span className="lpl-av lpl-av-muted" style={{ width: 28, height: 28 }} aria-hidden="true">
                          <LiveIcon name="chat" size={14} />
                        </span>
                        <span className="lpl-row-text">
                          <strong>{s.title ?? "Untitled conversation"}</strong>
                          <span className="lpl-row-sub">{kind === "heartbeats" ? "Heartbeat · assistant" : "Assistant"}</span>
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
