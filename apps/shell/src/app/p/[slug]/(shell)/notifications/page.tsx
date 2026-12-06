"use client";

// Activity (V1 "Activity" board, Live plan full flow): everything that happened, as a feed with
// All / Needs you / Done / Problems filters and Mark all read, beside a Daily digest card with the
// "Tell me right away when" alerts and quiet hours.
//
// Data is the space's real notification feed (GET /notifications, mark read). Alerts reach you by
// browser push, which carries approvals and failures; that is the one real switch. Per-alert
// choices, the daily digest and quiet hours have no backend yet, so their rows say so and their
// switches are shown disabled instead of pretending to save.

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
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
import { LiveBotAvatar, liveDayBucket, liveTime } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import "@/app/live-activity.css";

type Filter = "all" | "needs" | "done" | "problems";
type Tone = "needs" | "done" | "problem" | "info";

function parseTime(iso: string): string {
  return iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`;
}

function toneOf(n: AppNotification): Tone {
  if (n.kind === "approval_requested") return "needs";
  if (n.severity === "critical" || /fail|error|expired|revoked/i.test(n.kind)) return "problem";
  if (n.severity === "warning") return "needs";
  if (/complet|finish|done|succeed|passed|ready/i.test(n.kind)) return "done";
  return "info";
}

export default function NotificationsPage() {
  const params = useParams<{ slug: string }>();
  const router = useRouter();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [items, setItems] = React.useState<AppNotification[]>([]);
  const [bots, setBots] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [filter, setFilter] = React.useState<Filter>("all");
  const [query, setQuery] = React.useState("");
  const [markingAll, setMarkingAll] = React.useState(false);
  const [markError, setMarkError] = React.useState("");
  const [pushState, setPushState] = React.useState<"loading" | "unsupported" | "disabled" | "off" | "on">("loading");
  const [pushBusy, setPushBusy] = React.useState(false);
  const [pushError, setPushError] = React.useState("");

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
        if (!cancelled) setPushState("disabled");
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
        if (permission !== "granted") throw new Error("Allow notifications in your browser to turn alerts on.");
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
      setPushError(err instanceof Error ? err.message : "Could not update alerts.");
    } finally {
      setPushBusy(false);
    }
  }

  async function markAllRead() {
    if (!creds || !activeSpaceId) return;
    const unread = items.filter((n) => n.status === "unread");
    if (unread.length === 0) return;
    setMarkingAll(true);
    setMarkError("");
    const results = await Promise.allSettled(unread.map((n) => markNotificationRead(activeSpaceId, n.id, creds)));
    if (results.some((result) => result.status === "rejected")) setMarkError("Some items couldn't be marked read. Try again.");
    await refresh();
    setMarkingAll(false);
  }

  function hrefFor(n: AppNotification): string | null {
    if (n.kind === "approval_requested") return `/p/${params.slug}/approvals`;
    if (n.related_id) return `/p/${params.slug}/sessions/${encodeURIComponent(n.related_id)}`;
    if (n.project_id) return botHref(params.slug, n.project_id);
    return null;
  }

  function open(n: AppNotification, href: string) {
    if (n.status === "unread" && creds && activeSpaceId) {
      void markNotificationRead(activeSpaceId, n.id, creds).catch(() => {});
    }
    router.push(href);
  }

  const botById = new Map(bots.map((b) => [b.id, b]));
  const needsCount = items.filter((n) => toneOf(n) === "needs" && n.status === "unread").length;
  const problemCount = items.filter((n) => toneOf(n) === "problem" && n.status === "unread").length;
  const unreadCount = items.filter((n) => n.status === "unread").length;
  const needle = query.trim().toLowerCase();
  const visible = items.filter((n) => {
    const tone = toneOf(n);
    if (filter === "needs" && tone !== "needs") return false;
    if (filter === "done" && tone !== "done") return false;
    if (filter === "problems" && tone !== "problem") return false;
    if (!needle) return true;
    const bot = n.project_id ? botById.get(n.project_id)?.name ?? "" : "";
    return `${n.title} ${n.body} ${bot}`.toLowerCase().includes(needle);
  });
  const groups = (["Today", "Yesterday", "Earlier"] as const)
    .map((label) => ({ label, items: visible.filter((n) => liveDayBucket(parseTime(n.created_at)) === label) }))
    .filter((group) => group.items.length > 0);

  const tabs: Array<[Filter, string]> = [
    ["all", "All"],
    ["needs", needsCount ? `Needs you ${needsCount}` : "Needs you"],
    ["done", "Done"],
    ["problems", problemCount ? `Problems ${problemCount}` : "Problems"],
  ];

  const pushOn = pushState === "on";
  const pushAvailable = pushState === "on" || pushState === "off";
  const alerts: Array<{ label: string; viaPush: boolean }> = [
    { label: "A bot needs a decision", viaPush: true },
    { label: "Something fails for good", viaPush: true },
    { label: "A sign-in expires", viaPush: false },
    { label: "Credits pass 80%", viaPush: false },
    { label: "A routine finishes", viaPush: false },
  ];

  return (
    <div className="lact-page">
      <div className="lact-inner">
        <header className="lact-head">
          <h1>Activity</h1>
          <span className="lact-eyebrow">Everything that happened</span>
          <form className="lact-ask" role="search" onSubmit={(event) => event.preventDefault()}>
            <LiveIcon name="search" size={14} />
            <label htmlFor="lact-search" className="lact-sr">
              Search activity
            </label>
            <input
              id="lact-search"
              type="search"
              placeholder="Search what happened…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button type="submit" className="lact-ask-go" aria-label="Search">
              <LiveIcon name="arrow" size={13} />
            </button>
          </form>
        </header>

        <div className="lact-grid">
          <section className="lact-card lact-feed" aria-label="Activity">
            <div className="lact-toolbar">
              <div className="lact-seg" role="group" aria-label="Show">
                {tabs.map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="lact-pill"
                onClick={() => void markAllRead()}
                disabled={markingAll || unreadCount === 0}
              >
                {markingAll ? "Marking…" : "Mark all read"}
              </button>
            </div>
            {markError ? (
              <p className="lact-alert" role="alert">
                {markError}
              </p>
            ) : null}

            {loading ? (
              <output className="lact-empty">Loading…</output>
            ) : failed ? (
              <div className="lact-alert">
                <span role="alert">Couldn&rsquo;t load activity. This is a loading problem, not an empty list.</span>
                <button type="button" className="lact-pill" onClick={() => void refresh()}>
                  Retry
                </button>
              </div>
            ) : visible.length === 0 ? (
              <p className="lact-empty">
                {needle
                  ? "Nothing matches that search."
                  : filter === "all"
                    ? "Nothing yet. What your bots do will show up here."
                    : filter === "needs"
                      ? "Nothing needs you right now."
                      : filter === "problems"
                        ? "No problems. Everything is running."
                        : "Nothing finished yet."}
              </p>
            ) : (
              groups.map((group) => (
                <div key={group.label} className="lact-group">
                  <div className="lact-label">{group.label}</div>
                  {group.items.map((n) => {
                    const bot = n.project_id ? botById.get(n.project_id) : undefined;
                    const tone = toneOf(n);
                    const href = hrefFor(n);
                    const unread = n.status === "unread";
                    return (
                      <div
                        key={n.id}
                        className={`lact-row${unread && tone === "needs" ? " is-needs" : ""}${unread ? " is-unread" : ""}`}
                      >
                        {n.project_id ? (
                          <LiveBotAvatar id={n.project_id} name={bot?.name ?? n.title} size={30} />
                        ) : (
                          <span className="lact-sys" aria-hidden="true">
                            <LiveIcon name={tone === "problem" ? "close" : "bell"} size={14} />
                          </span>
                        )}
                        <span className="lact-text">
                          <strong>{n.title}</strong>
                          <span>{[bot?.name, n.body].filter(Boolean).join(" · ") || "Space"}</span>
                        </span>
                        <span
                          className={`lact-dot lact-dot-${unread ? tone : "read"}`}
                          role="img"
                          aria-label={unread ? (tone === "needs" ? "Needs you" : tone === "problem" ? "Problem" : "New") : "Read"}
                        />
                        <span className="lact-time" title={n.created_at}>
                          {liveTime(parseTime(n.created_at))}
                        </span>
                        {href ? (
                          <button type="button" className="lact-pill" onClick={() => open(n, href)}>
                            Open
                          </button>
                        ) : (
                          <span className="lact-pill-spacer" aria-hidden="true" />
                        )}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </section>

          <aside className="lact-card lact-side" aria-labelledby="lact-digest-title">
            <h2 id="lact-digest-title">Daily digest</h2>
            <div className="lact-digest">
              <strong>Not available yet</strong>
              <span>
                A once-a-day summary of what got done and what waits on you isn&rsquo;t offered yet. Until then, everything
                lands in this feed.
              </span>
            </div>

            <div className="lact-label">Tell me right away when</div>
            {pushAvailable ? (
              <label className="lact-toggle-row">
                <span>Alerts in this browser</span>
                <input type="checkbox" checked={pushOn} disabled={pushBusy} onChange={() => void togglePush()} />
                <span className="lact-switch" aria-hidden="true" />
              </label>
            ) : (
              <p className="lact-note">
                {pushState === "loading"
                  ? "Checking this browser…"
                  : pushState === "unsupported"
                    ? "This browser can't show alerts."
                    : "Alerts aren't set up for this account yet."}
              </p>
            )}
            {alerts.map((alert) => (
              <label key={alert.label} className="lact-toggle-row is-fixed">
                <span>{alert.label}</span>
                <input type="checkbox" checked={alert.viaPush && pushOn} disabled readOnly />
                <span className="lact-switch" aria-hidden="true" />
              </label>
            ))}
            <p className="lact-note">
              Browser alerts carry decisions and failures. Choosing other alerts one by one isn&rsquo;t available yet.
            </p>
            {pushError ? (
              <p className="lact-alert" role="alert">
                {pushError}
              </p>
            ) : null}

            <div className="lact-label">Quiet hours</div>
            <p className="lact-note">Quiet hours aren&rsquo;t available yet; alerts arrive whenever they happen.</p>
          </aside>
        </div>
      </div>
    </div>
  );
}
