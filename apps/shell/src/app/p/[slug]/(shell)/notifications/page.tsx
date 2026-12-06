"use client";

// Activity (Live plan LPActivity / MActivity) — what your assistant and its bots want you to
// know about: an approval that opened, a run that couldn't finish, a connector that needs setup.
// Distinct from Approvals: reading this page answers nothing (an approval links to Approvals).
//
// From the board: filter chips (All / Needs you / Bots / People / Notify me), one timeline card
// with rows of time · avatar · text + sub · action, and a "How to reach you" card. Push is the
// real browser-push subscription; email and text delivery have no backend yet, so their cards
// say so instead of showing switches that do nothing.

import * as React from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getBrowserPushConfig,
  listNotifications,
  listProjects,
  markNotificationRead,
  removeBrowserPushSubscription,
  saveBrowserPushSubscription,
  type AppNotification,
  type Project,
} from "@/lib/api";
import { botHref } from "@/lib/bot-routes";
import { botColor, initialOf } from "@/lib/bot-color";
import { liveDayBucket, liveTime } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import "@/app/live-lists.css";

type Filter = "all" | "needs" | "bots" | "people" | "unread";

function parseTime(iso: string): string {
  return iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`;
}

function needsYou(n: AppNotification): boolean {
  return n.kind === "approval_requested" || n.severity !== "info";
}

function fromBot(n: AppNotification): boolean {
  return Boolean(n.project_id || n.source_agent_id);
}

export default function NotificationsPage() {
  const params = useParams<{ slug: string }>();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [items, setItems] = React.useState<AppNotification[]>([]);
  const [bots, setBots] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [filter, setFilter] = React.useState<Filter>("all");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [pushState, setPushState] = React.useState<"loading" | "unsupported" | "disabled" | "off" | "on">("loading");
  const [pushBusy, setPushBusy] = React.useState(false);
  const [pushError, setPushError] = React.useState("");
  const reachRef = React.useRef<HTMLElement>(null);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds || !activeSpaceId) return;
    setLoading(true);
    try {
      setItems(await listNotifications(activeSpaceId, creds, { limit: 100 }));
      setFailed(false);
    } catch {
      // Distinct from "nothing here" — a load failure must never read as "all clear".
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  React.useEffect(() => {
    if (!creds || !activeSpaceId) return;
    listProjects(activeSpaceId, creds)
      .then(setBots)
      .catch(() => setBots([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    let cancelled = false;
    if (!creds || !activeSpaceId) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }
    void (async () => {
      try {
        const config = await getBrowserPushConfig(activeSpaceId, creds);
        if (cancelled) return;
        if (!config.enabled || !config.publicKey) {
          setPushState("disabled");
          return;
        }
        const registration = await navigator.serviceWorker.register("/sw.js");
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) setPushState(subscription ? "on" : "off");
      } catch {
        if (!cancelled) {
          setPushState("disabled");
          setPushError("Push notifications are unavailable for this account.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function togglePush() {
    if (!creds || !activeSpaceId) return;
    setPushBusy(true);
    setPushError("");
    try {
      const config = await getBrowserPushConfig(activeSpaceId, creds);
      if (!config.enabled || !config.publicKey) throw new Error("Push notifications are not configured yet.");
      const registration = await navigator.serviceWorker.register("/sw.js");
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        await removeBrowserPushSubscription(activeSpaceId, existing.endpoint, creds);
        await existing.unsubscribe();
        setPushState("off");
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw new Error("Allow notifications in your browser to enable push.");
        const encoded = config.publicKey.replace(/-/g, "+").replace(/_/g, "/");
        const rawKey = Uint8Array.from(atob(encoded + "=".repeat((4 - (encoded.length % 4)) % 4)), (char) => char.charCodeAt(0));
        const created = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: rawKey as BufferSource });
        try {
          await saveBrowserPushSubscription(activeSpaceId, created.toJSON(), creds);
        } catch (error) {
          await created.unsubscribe();
          throw error;
        }
        setPushState("on");
      }
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "Could not update push notifications.");
    } finally {
      setPushBusy(false);
    }
  }

  async function markRead(n: AppNotification) {
    if (!creds || !activeSpaceId) return;
    setBusyId(n.id);
    try {
      await markNotificationRead(activeSpaceId, n.id, creds);
      await refresh();
    } catch {
      /* leave it unread — the button stays visible to retry */
    } finally {
      setBusyId(null);
    }
  }

  const botById = new Map(bots.map((b) => [b.id, b]));
  const unreadCount = items.filter((n) => n.status === "unread").length;
  const visible = items.filter((n) =>
    filter === "needs" ? needsYou(n) : filter === "bots" ? fromBot(n) : filter === "people" ? !fromBot(n) : filter === "unread" ? n.status === "unread" : true
  );
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((n) => liveDayBucket(parseTime(n.created_at)) === label) }))
    .filter((group) => group.items.length > 0);

  const chips: Array<[Filter, string]> = [
    ["all", "All"],
    ["needs", "Needs you"],
    ["bots", "Bots"],
    ["people", "People"],
    ["unread", `Unread${unreadCount ? ` · ${unreadCount}` : ""}`],
  ];

  return (
    <div className="lpl-page">
      <div className="lpl-inner">
        <header className="lpl-head">
          <h1>Activity</h1>
          <span className="lpl-head-sub">What your crew did and what needs you</span>
          <div className="lpl-head-right">
            <div className="lpl-chips" role="group" aria-label="Show">
              {chips.map(([key, label]) => (
                <button key={key} type="button" className="lpl-chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="lpl-chip"
                onClick={() => reachRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                <LiveIcon name="bell" size={14} />
                Notify me
              </button>
            </div>
          </div>
        </header>

        {pushError ? (
          <div className="lpl-alert" role="alert">
            {pushError}
          </div>
        ) : null}

        <section className="lpl-card" aria-label="Activity">
          {loading ? (
            <output className="lpl-empty">Loading…</output>
          ) : failed ? (
            <div className="lpl-alert">
              <span role="alert">Couldn&rsquo;t load activity — this is a loading problem, not an empty list.</span>
              <button type="button" className="lpl-btn lpl-btn-sm" onClick={() => void refresh()}>
                Retry
              </button>
            </div>
          ) : visible.length === 0 ? (
            <p className="lpl-empty">
              {filter === "all" ? "Nothing yet. What your bots do will show up here." : filter === "unread" ? "Nothing unread. You're caught up." : "Nothing here."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.label}>
                {groups.length > 1 || group.label !== "Today" ? <div className="lpl-label" style={{ margin: "8px 0 2px" }}>{group.label}</div> : null}
                {group.items.map((n) => {
                  const bot = n.project_id ? botById.get(n.project_id) : undefined;
                  const time = liveTime(parseTime(n.created_at));
                  return (
                    <div key={n.id} className={`lpl-feed-row${n.status === "unread" ? " is-unread" : ""}`}>
                      <span className="lpl-feed-time" title={n.created_at}>
                        {time}
                      </span>
                      {n.project_id ? (
                        <span
                          className="lpl-av"
                          aria-hidden="true"
                          style={{ width: 32, height: 32, fontSize: 14, background: botColor(n.project_id).hex }}
                        >
                          {initialOf(bot?.name ?? n.title)}
                        </span>
                      ) : (
                        <span
                          className={`lpl-av lpl-sev-${n.severity === "critical" ? "critical" : n.severity === "warning" ? "warning" : "info"}`}
                          aria-hidden="true"
                          style={{ width: 32, height: 32, fontSize: 14 }}
                        >
                          {n.severity === "info" ? <LiveIcon name="bell" size={14} /> : "!"}
                        </span>
                      )}
                      <span className="lpl-feed-text">
                        <strong>{n.title}</strong>
                        <span>
                          {[bot?.name, n.body].filter(Boolean).join(" · ")}
                          <span className="lpl-feed-meta">{n.body || bot ? " · " : ""}{time}</span>
                        </span>
                        {n.source_agent_id ? <span data-technical-detail="identifiers">from {n.source_agent_id}</span> : null}
                      </span>
                      <span className="lpl-feed-actions">
                        {n.kind === "approval_requested" ? (
                          <Link className="lpl-btn lpl-btn-sm lpl-btn-dark" href={`/p/${params.slug}/approvals`}>
                            Review
                          </Link>
                        ) : null}
                        {n.related_id ? (
                          <Link className="lpl-btn lpl-btn-sm" href={`/p/${params.slug}/sessions/${encodeURIComponent(n.related_id)}`}>
                            Open chat
                          </Link>
                        ) : null}
                        {n.project_id && !n.related_id ? (
                          <Link className="lpl-btn lpl-btn-sm" href={botHref(params.slug, n.project_id)}>
                            Open bot
                          </Link>
                        ) : null}
                        {n.status === "unread" ? (
                          <button type="button" className="lpl-btn lpl-btn-sm" onClick={() => void markRead(n)} disabled={busyId === n.id}>
                            {busyId === n.id ? "…" : "Mark read"}
                          </button>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </section>

        <section className="lpl-card" ref={reachRef} aria-labelledby="lpl-reach-title" style={{ scrollMarginTop: 16 }}>
          <h2 className="lpl-card-title" id="lpl-reach-title">
            How to reach you
          </h2>
          <div className="lpl-reach">
            <div>
              <strong>
                <LiveIcon name="bell" size={16} />
                Push
              </strong>
              {pushState === "on" || pushState === "off" ? (
                <label className="lpl-switch">
                  <input type="checkbox" checked={pushState === "on"} disabled={pushBusy} onChange={() => void togglePush()} />
                  <span className="lpl-switch-track" aria-hidden="true" />
                  <span>{pushBusy ? "Updating…" : "Approvals and failures in this browser"}</span>
                </label>
              ) : (
                <span className="lpl-muted">
                  {pushState === "loading"
                    ? "Checking this browser…"
                    : pushState === "unsupported"
                      ? "This browser does not support push notifications."
                      : "Push isn't set up for this account yet."}
                </span>
              )}
            </div>
            <div>
              <strong>
                <LiveIcon name="chat" size={16} />
                Email
              </strong>
              <span className="lpl-muted">Email summaries aren&rsquo;t available yet.</span>
            </div>
            <div>
              <strong>
                <LiveIcon name="chat" size={16} />
                Text
              </strong>
              <span className="lpl-muted">Text alerts aren&rsquo;t available yet.</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
