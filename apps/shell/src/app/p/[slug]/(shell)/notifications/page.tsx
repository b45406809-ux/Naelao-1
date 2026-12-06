"use client";

// Notifications — what your assistant/its agents want you to know about: an approval that opened,
// a run that couldn't finish, a connector that needs setup. Distinct from Approvals: a
// notification doesn't necessarily need a decision, it just needs to be seen — reading this page
// does not answer anything (an approval-kind notification links you to the Approvals page).

import * as React from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { LiveCard, LiveChips, LivePage, LivePageHeader } from "@/components/live/LivePage";
import "@/app/live-pages-ws-admin.css";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { getBrowserPushConfig, listNotifications, markNotificationRead, removeBrowserPushSubscription, saveBrowserPushSubscription, type AppNotification } from "@/lib/api";
import { botHref } from "@/lib/bot-routes";

const FILTERS: ReadonlyArray<{ key: "unread" | "all"; label: string }> = [
  { key: "unread", label: "Unread" },
  { key: "all", label: "All" },
];

function timeAgo(iso: string): string {
  const ms = Date.now() - Date.parse(iso.endsWith("Z") ? iso : `${iso}Z`);
  if (ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function NotificationsPage() {
  const params = useParams<{ slug: string }>();
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const [items, setItems] = React.useState<AppNotification[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [showRead, setShowRead] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [pushState, setPushState] = React.useState<"loading" | "unsupported" | "disabled" | "off" | "on">("loading");
  const [pushBusy, setPushBusy] = React.useState(false);
  const [pushError, setPushError] = React.useState("");

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds || !activeSpaceId) return;
    setLoading(true);
    try {
      setItems(await listNotifications(activeSpaceId, creds, showRead ? {} : { status: "unread" }));
      setFailed(false);
    } catch {
      // Distinct from "nothing here" — a load failure must never read as "all clear".
      setFailed(true);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session, showRead]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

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
        if (!config.enabled || !config.publicKey) { setPushState("disabled"); return; }
        const registration = await navigator.serviceWorker.register("/sw.js");
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) setPushState(subscription ? "on" : "off");
      } catch {
        if (!cancelled) { setPushState("disabled"); setPushError("Push notifications are unavailable for this account."); }
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  async function togglePush() {
    if (!creds || !activeSpaceId) return;
    setPushBusy(true); setPushError("");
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
        const rawKey = Uint8Array.from(atob(encoded + "=".repeat((4 - encoded.length % 4) % 4)), (char) => char.charCodeAt(0));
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
    } finally { setPushBusy(false); }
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

  const pushButton = pushState === "on" || pushState === "off" ? (
    <button type="button" className="lp-chip" aria-pressed={pushState === "on"} onClick={() => void togglePush()} disabled={pushBusy}>
      {pushBusy ? "Updating…" : pushState === "on" ? "Turn off browser push" : "Enable browser push"}
    </button>
  ) : null;

  return (
    <LivePage>
      <LivePageHeader
        title="Activity"
        sub="What your assistant and its agents want you to know about. An approval waiting on you shows here too — open Approvals to decide it."
        actions={
          <>
            <LiveChips
              label="Show"
              options={FILTERS}
              value={showRead ? "all" : "unread"}
              onChange={(key) => setShowRead(key === "all")}
            />
            {pushButton}
          </>
        }
      />
      {pushError ? <div className="lp-alert" role="alert">{pushError}</div> : null}
      {pushState === "unsupported" ? <p className="lp-note">This browser does not support push notifications.</p> : null}

      <LiveCard>
        {loading ? (
          <p className="lp-note" role="status">Loading…</p>
        ) : failed ? (
          <div className="lp-alert">
            <span role="alert">Couldn&rsquo;t load notifications — this is a loading problem, not an empty list.</span>
            <button type="button" className="lp-btn lp-btn-sm" onClick={() => void refresh()}>Retry</button>
          </div>
        ) : items.length === 0 ? (
          <div className="lp-empty">{showRead ? "Nothing yet." : "Nothing unread. You're caught up."}</div>
        ) : (
          <div className="lp-list">
            {items.map((n) => (
              <div key={n.id} className={`lp-activity-row${n.status === "unread" ? "" : " is-read"}`}>
                <span className="lp-activity-time" title={n.created_at}>{timeAgo(n.created_at)}</span>
                <span className={`lp-activity-sev sev-${n.severity === "critical" ? "critical" : n.severity === "warning" ? "warning" : "info"}`} aria-hidden="true">
                  {n.severity === "critical" ? "!" : n.severity === "warning" ? "!" : "•"}
                </span>
                <div className="lp-activity-text">
                  <strong>{n.title}</strong>
                  {n.body && <span>{n.body}</span>}
                  {n.source_agent_id && <span data-technical-detail="identifiers">from {n.source_agent_id}</span>}
                  {(n.project_id || n.related_id || n.kind === "approval_requested") && (
                    <div className="lp-activity-links">
                      {n.related_id && <Link className="lp-btn lp-btn-sm" href={`/p/${params.slug}/sessions/${encodeURIComponent(n.related_id)}`}>Open task conversation</Link>}
                      {n.project_id && <Link className="lp-btn lp-btn-sm" href={botHref(params.slug, n.project_id)}>Open bot</Link>}
                      {n.kind === "approval_requested" && <Link className="lp-btn lp-btn-sm lp-btn-primary" href={`/p/${params.slug}/approvals`}>Review in Approvals →</Link>}
                    </div>
                  )}
                </div>
                <div className="lp-activity-actions">
                  {n.status === "unread" && (
                    <button type="button" className="lp-btn lp-btn-sm" onClick={() => void markRead(n)} disabled={busyId === n.id}>
                      {busyId === n.id ? "…" : "Mark read"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </LiveCard>
    </LivePage>
  );
}
