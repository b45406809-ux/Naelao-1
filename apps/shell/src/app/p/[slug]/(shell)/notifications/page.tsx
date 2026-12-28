"use client";

// Activity (V1 "Activity" board, Live plan full flow): everything that happened, as a feed with
// All / Needs you / Done / Problems filters and Mark all read, beside a Daily digest card with the
// "Tell me right away when" alerts and quiet hours.
//
// Data is the space's real notification feed (GET /notifications, mark read). Alerts reach you by
// browser push. Your per-alert switches, quiet hours and the daily digest are your own preferences
// in this Space (GET/PUT /notification-preferences): switches and quiet hours decide which browser
// pushes are sent (everything is still recorded in this feed); the digest is an in-app item, optionally emailed. Each
// change saves at once, shows optimistically and rolls back with an error if the save fails.

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  getBrowserPushConfig,
  getNotificationPreferences,
  listNotifications,
  listProjects,
  markNotificationRead,
  removeBrowserPushSubscription,
  saveBrowserPushSubscription,
  saveNotificationPreferences,
  type AppNotification,
  type NotificationAlertKind,
  type NotificationPreferences,
  type NotificationPreferencesUpdate,
  type Project,
} from "@/lib/api";
import { botHref } from "@/lib/bot-routes";
import { HHMM, browserTimeZone, mergePreferences, preferenceErrorText, timeZoneOptions } from "@/lib/notification-preferences";
import { LiveProjectAvatar, liveDayBucket, liveTime } from "@/components/live/LivePage";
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
  const [prefs, setPrefs] = React.useState<NotificationPreferences | null>(null);
  const [prefsStored, setPrefsStored] = React.useState(false);
  const [prefsState, setPrefsState] = React.useState<"loading" | "ready" | "failed">("loading");
  const [prefsError, setPrefsError] = React.useState("");
  const [prefsSaving, setPrefsSaving] = React.useState(0);
  const saveSeq = React.useRef(0);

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

  const loadPrefs = React.useCallback(async () => {
    if (!creds || !activeSpaceId) return;
    setPrefsState("loading");
    try {
      const res = await getNotificationPreferences(activeSpaceId, creds);
      setPrefs(res.preferences);
      setPrefsStored(res.stored);
      setPrefsState("ready");
    } catch {
      setPrefsState("failed");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void loadPrefs();
  }, [loadPrefs]);

  // Optimistic: show the change now, keep the server's answer, roll back on failure. Only the latest
  // save's answer (or rollback) is applied, so quick successive changes don't flicker backwards.
  async function savePrefs(update: NotificationPreferencesUpdate) {
    if (!creds || !activeSpaceId || !prefs) return;
    const before = prefs;
    // The first save stores this browser's time zone, so quiet hours and the digest use local time.
    const withZone = !prefsStored && update.timezone === undefined ? { ...update, timezone: browserTimeZone() } : update;
    const seq = ++saveSeq.current;
    setPrefs(mergePreferences(before, withZone));
    setPrefsError("");
    setPrefsSaving((n) => n + 1);
    try {
      const res = await saveNotificationPreferences(activeSpaceId, withZone, creds);
      if (seq === saveSeq.current) {
        setPrefs(res.preferences);
        setPrefsStored(true);
      }
    } catch (err) {
      if (seq === saveSeq.current) setPrefs(before);
      setPrefsError(preferenceErrorText(err));
    } finally {
      setPrefsSaving((n) => n - 1);
    }
  }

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
  const alerts: Array<{ kind: NotificationAlertKind; label: string }> = [
    { kind: "decision", label: "A bot needs a decision" },
    { kind: "failure", label: "Something fails for good" },
    { kind: "sign_in", label: "A sign-in expires" },
    { kind: "credits", label: "Credits pass 80%" },
    { kind: "routine", label: "A routine finishes" },
  ];
  const prefsReady = prefsState === "ready" && prefs !== null;
  const zones = prefs ? timeZoneOptions(prefs.timezone) : [];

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
                          <LiveProjectAvatar project={bot} id={n.project_id} name={bot?.name ?? n.title} size={30} />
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
              <strong>Once a day, in this feed</strong>
              <span>A summary of what got done and what waits on you, built from your activity here.</span>
            </div>
            {prefsState === "loading" ? (
              <output className="lact-note">Loading your settings…</output>
            ) : prefsState === "failed" ? (
              <div className="lact-alert">
                <span role="alert">Couldn&rsquo;t load your notification settings.</span>
                <button type="button" className="lact-pill" onClick={() => void loadPrefs()}>
                  Retry
                </button>
              </div>
            ) : null}
            {prefsReady ? (
              <>
                <label className="lact-toggle-row">
                  <span>Send me a daily digest</span>
                  <input
                    type="checkbox"
                    checked={prefs.digest.enabled}
                    onChange={(event) => void savePrefs({ digest: { enabled: event.target.checked } })}
                  />
                  <span className="lact-switch" aria-hidden="true" />
                </label>
                <label className="lact-field-row">
                  <span>At</span>
                  <input
                    type="time"
                    value={prefs.digest.time}
                    disabled={!prefs.digest.enabled}
                    onChange={(event) => {
                      if (HHMM.test(event.target.value)) void savePrefs({ digest: { time: event.target.value } });
                    }}
                  />
                </label>
                <label className="lact-toggle-row">
                  <span>Also email it to me</span>
                  <input
                    type="checkbox"
                    checked={prefs.digest.channel === "email"}
                    disabled={!prefs.digest.enabled}
                    onChange={(event) => void savePrefs({ digest: { channel: event.target.checked ? "email" : "in_app" } })}
                  />
                  <span className="lact-switch" aria-hidden="true" />
                </label>
                <p className="lact-note">
                  Delivered here in Activity ({prefs.timezone}), and to your verified email if you turn that on. WhatsApp isn&rsquo;t offered.
                </p>
              </>
            ) : null}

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
              <label key={alert.kind} className={`lact-toggle-row${prefsReady ? "" : " is-fixed"}`}>
                <span>{alert.label}</span>
                <input
                  type="checkbox"
                  checked={prefs ? prefs.alerts[alert.kind] : false}
                  disabled={!prefsReady}
                  onChange={(event) => void savePrefs({ alerts: { [alert.kind]: event.target.checked } })}
                />
                <span className="lact-switch" aria-hidden="true" />
              </label>
            ))}
            <p className="lact-note">
              These choose which browser alerts reach you{pushOn ? "" : " once alerts are on in this browser"}. Everything
              is still recorded in this feed.
            </p>
            {pushError ? (
              <p className="lact-alert" role="alert">
                {pushError}
              </p>
            ) : null}

            <div className="lact-label">Quiet hours</div>
            {prefsReady ? (
              <>
                <label className="lact-toggle-row">
                  <span>Hold alerts during quiet hours</span>
                  <input
                    type="checkbox"
                    checked={prefs.quiet_hours.enabled}
                    onChange={(event) => void savePrefs({ quiet_hours: { enabled: event.target.checked } })}
                  />
                  <span className="lact-switch" aria-hidden="true" />
                </label>
                <div className="lact-field-pair">
                  <label className="lact-field-row">
                    <span>From</span>
                    <input
                      type="time"
                      value={prefs.quiet_hours.start}
                      disabled={!prefs.quiet_hours.enabled}
                      onChange={(event) => {
                        if (HHMM.test(event.target.value)) void savePrefs({ quiet_hours: { start: event.target.value } });
                      }}
                    />
                  </label>
                  <label className="lact-field-row">
                    <span>To</span>
                    <input
                      type="time"
                      value={prefs.quiet_hours.end}
                      disabled={!prefs.quiet_hours.enabled}
                      onChange={(event) => {
                        if (HHMM.test(event.target.value)) void savePrefs({ quiet_hours: { end: event.target.value } });
                      }}
                    />
                  </label>
                </div>
                <label className="lact-field-row">
                  <span>Time zone</span>
                  <select value={prefs.timezone} onChange={(event) => void savePrefs({ timezone: event.target.value })}>
                    {zones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="lact-note">
                  During quiet hours only payment and failure alerts are pushed. Everything else waits in this feed.
                </p>
              </>
            ) : prefsState === "loading" ? (
              <output className="lact-note">Loading…</output>
            ) : (
              <p className="lact-note">Quiet hours can&rsquo;t be changed until your settings load.</p>
            )}
            {prefsSaving > 0 ? <output className="lact-note">Saving…</output> : null}
            {prefsError ? (
              <p className="lact-alert" role="alert">
                {prefsError}
              </p>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  );
}
