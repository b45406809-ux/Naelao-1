"use client";

// What may interrupt this person, when, and the daily summary.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getApprovalEmail, saveApprovalEmail, getBrowserPushConfig, getNotificationPreferences, removeBrowserPushSubscription, saveBrowserPushSubscription, saveNotificationPreferences, type NotificationAlertKind, type NotificationPreferencesResponse, type NotificationPreferencesUpdate, type SessionCredentials } from "@/lib/api";
import { registerServiceWorker } from "@/lib/service-worker";
import { HHMM, browserTimeZone, mergePreferences, preferenceErrorText, timeZoneOptions } from "@/lib/notification-preferences";
import { Failed, Field, Input, Loading, Note, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";

type Scope = { spaceId: string; session: SessionCredentials };
type Kind = NotificationAlertKind | "mention";
const KINDS = [
  { kind: "decision", key: "people.alert.decision" }, { kind: "mention", key: "people.alert.mention" }, { kind: "failure", key: "people.alert.failure" }, { kind: "sign_in", key: "people.alert.signIn" }, { kind: "credits", key: "people.alert.credits" }, { kind: "routine", key: "people.alert.routine" },
] as const satisfies ReadonlyArray<{ kind: Kind; key: string }>;

function usePush({ spaceId, session }: Scope) {
  const { say } = useFeedback();
  const [state, setState] = React.useState<"loading" | "missing" | "closed" | "off" | "on">("loading");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    let stale = false;
    const set = (next: typeof state) => { if (!stale) setState(next); };
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { set("missing"); return; }
    void (async () => {
      try {
        const config = await getBrowserPushConfig(spaceId, session);
        if (!config.enabled || !config.publicKey) { set("closed"); return; }
        const worker = await registerServiceWorker();
        if (!worker) { set("missing"); return; }
        set(await worker.pushManager.getSubscription() ? "on" : "off");
      } catch { set("closed"); }
    })();
    return () => { stale = true; };
  }, [spaceId, session]);
  const toggle = async () => {
    setBusy(true);
    try {
      const config = await getBrowserPushConfig(spaceId, session);
      if (!config.enabled || !config.publicKey) { setState("closed"); return; }
      const worker = await registerServiceWorker();
      if (!worker) { setState("missing"); return; }
      const now = await worker.pushManager.getSubscription();
      if (now) { await removeBrowserPushSubscription(spaceId, now.endpoint, session); await now.unsubscribe(); setState("off"); say(t("t.alertsOff")); return; }
      if (await Notification.requestPermission() !== "granted") { say(t("t.alertsBlocked")); return; }
      const text = config.publicKey.replace(/-/g, "+").replace(/_/g, "/");
      const key = Uint8Array.from(atob(text + "=".repeat((4 - text.length % 4) % 4)), (letter) => letter.charCodeAt(0));
      const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
      try { await saveBrowserPushSubscription(spaceId, made.toJSON(), session); } catch (cause) { await made.unsubscribe(); throw cause; }
      setState("on"); say(t("t.alertsOn"));
    } catch (cause) { say(plainError(cause, t("t.alertsFailed"))); } finally { setBusy(false); }
  };
  return { state, busy, toggle };
}

export function Alerts(scope: Scope) {
  const { spaceId, session } = scope, push = usePush(scope), { say } = useFeedback();
  const { data, error, reload, setData } = useLoad(() => getNotificationPreferences(spaceId, session), [spaceId]);
  const mail = useLoad(() => getApprovalEmail(spaceId, session), [spaceId]);
  const turn = React.useRef(0), latest = React.useRef<NotificationPreferencesResponse | null>(null);
  latest.current = data;
  if (error) return <Failed onRetry={() => void reload()}>{st("people.alert.failed")} {error}</Failed>;
  if (!data) return <Loading />;
  const prefs = data.preferences, { digest, quiet_hours: quiet } = prefs;
  const save = async (update: NotificationPreferencesUpdate) => {
    const before = latest.current!, mine = ++turn.current;
    // The first save also stores this browser's time zone, so the hours are local ones.
    const full = !before.stored && update.timezone === undefined ? { ...update, timezone: browserTimeZone() } : update;
    setData({ ...before, preferences: mergePreferences(before.preferences, full) });
    try { const next = await saveNotificationPreferences(spaceId, full, session); if (mine === turn.current) setData(next); }
    catch (cause) { if (mine === turn.current) setData(before); say(preferenceErrorText(cause)); }
  };
  const time = (value: string, change: (next: string) => void) => ({ type: "time", value, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { if (HHMM.test(event.target.value)) change(event.target.value); } });
  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, padding: "4px 0 12px" };
  return (
    <div>
      <Rows label={st("people.alert.tellMe")}>
        {push.state === "on" || push.state === "off" ? <Row title={st("people.alert.browser")} sub={push.state === "on" ? st("people.alert.browserOn") : st("people.alert.browserOff")}><Switch label={st("people.alert.browser")} on={push.state === "on"} disabled={push.busy} onChange={() => void push.toggle()} /></Row>
          : push.state === "loading" ? null : <div style={{ padding: "10px 0" }}><Note>{push.state === "missing" ? st("people.alert.noBrowser") : st("people.alert.closed")}</Note></div>}
        {mail.data === null ? null : <Row title={st("people.alert.approvalEmail")} sub={st("people.alert.approvalEmailSub")}><Switch label={st("people.alert.approvalEmail")} on={mail.data} onChange={(on) => { mail.setData(on); void saveApprovalEmail(spaceId, on, session).catch(() => { mail.setData(!on); say(st("people.alert.failed")); }); }} /></Row>}
        {KINDS.map(({ kind, key }) => <Row key={kind} title={st(key)}><Switch label={st(key)} on={(prefs.alerts as Partial<Record<Kind, boolean>>)[kind] ?? true} onChange={(on) => void save({ alerts: { [kind]: on } })} /></Row>)}
      </Rows>
      <Rows label={st("people.alert.quiet")}>
        <Row title={st("people.alert.hold")} sub={st("people.alert.holdSub")}><Switch label={st("people.alert.hold")} on={quiet.enabled} onChange={(on) => void save({ quiet_hours: { enabled: on } })} /></Row>
        {quiet.enabled ? <div style={grid}><Field label={st("people.alert.from")}><Input {...time(quiet.start, (start) => void save({ quiet_hours: { start } }))} /></Field><Field label={st("people.alert.until")}><Input {...time(quiet.end, (end) => void save({ quiet_hours: { end } }))} /></Field></div> : null}
      </Rows>
      <Rows label={st("people.alert.digest")}>
        <Row title={st("people.alert.oneSummary")} sub={st("people.alert.oneSummarySub")}><Switch label={st("people.alert.oneSummary")} on={digest.enabled} onChange={(on) => void save({ digest: { enabled: on } })} /></Row>
        {digest.enabled ? <><div style={grid}><Field label={st("people.alert.at")}><Input {...time(digest.time, (next) => void save({ digest: { time: next } }))} /></Field></div>
          {data.digest_channels.includes("email") || digest.channel === "email" ? <Row title={st("people.alert.email")} sub={st("people.alert.emailSub")}><Switch label={st("people.alert.email")} on={digest.channel === "email"} onChange={(on) => void save({ digest: { channel: on ? "email" : "in_app" } })} /></Row> : null}</> : null}
      </Rows>
      <div style={{ marginTop: 14, maxWidth: 320 }}><Field label={st("people.alert.zone")}><Select value={prefs.timezone} onChange={(event) => void save({ timezone: event.target.value })}>{timeZoneOptions(prefs.timezone).map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}</Select></Field></div>
    </div>
  );
}
