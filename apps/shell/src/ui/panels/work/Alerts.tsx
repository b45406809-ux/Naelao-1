"use client";

// What may interrupt this person, when, and the daily summary.

import * as React from "react";
import { getBrowserPushConfig, getNotificationPreferences, removeBrowserPushSubscription, saveBrowserPushSubscription, saveNotificationPreferences, type NotificationAlertKind, type NotificationPreferencesResponse, type NotificationPreferencesUpdate, type SessionCredentials } from "@/lib/api";
import { registerServiceWorker } from "@/lib/service-worker";
import { HHMM, browserTimeZone, mergePreferences, preferenceErrorText, timeZoneOptions } from "@/lib/notification-preferences";
import { Failed, Field, Input, Loading, Note, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";

type Scope = { spaceId: string; session: SessionCredentials };
type Kind = NotificationAlertKind | "mention";
const KINDS: ReadonlyArray<{ kind: Kind; title: string }> = [
  { kind: "decision", title: "A bot needs a decision" }, { kind: "mention", title: "Someone @mentions you" }, { kind: "failure", title: "Something failed for good" }, { kind: "sign_in", title: "An app sign-in expired" }, { kind: "credits", title: "Credits pass 80%" }, { kind: "routine", title: "Scheduled work finished" },
];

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
      if (now) { await removeBrowserPushSubscription(spaceId, now.endpoint, session); await now.unsubscribe(); setState("off"); say("Alerts are off in this browser."); return; }
      if (await Notification.requestPermission() !== "granted") { say("Your browser blocks alerts. Allow them for this site, then try again."); return; }
      const text = config.publicKey.replace(/-/g, "+").replace(/_/g, "/");
      const key = Uint8Array.from(atob(text + "=".repeat((4 - text.length % 4) % 4)), (letter) => letter.charCodeAt(0));
      const made = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
      try { await saveBrowserPushSubscription(spaceId, made.toJSON(), session); } catch (cause) { await made.unsubscribe(); throw cause; }
      setState("on"); say("Alerts are on in this browser.");
    } catch (cause) { say(plainError(cause, "Alerts could not be changed. Try again.")); } finally { setBusy(false); }
  };
  return { state, busy, toggle };
}

export function Alerts(scope: Scope) {
  const { spaceId, session } = scope, push = usePush(scope), { say } = useFeedback();
  const { data, error, reload, setData } = useLoad(() => getNotificationPreferences(spaceId, session), [spaceId]);
  const turn = React.useRef(0), latest = React.useRef<NotificationPreferencesResponse | null>(null);
  latest.current = data;
  if (error) return <Failed onRetry={() => void reload()}>Your alert settings did not load. {error}</Failed>;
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
      <Rows label="Tell me right away when">
        {push.state === "on" || push.state === "off" ? <Row title="Alerts in this browser" sub={push.state === "on" ? "On. Pick below what they are about." : "Turn this on to get the ones below."}><Switch label="Alerts in this browser" on={push.state === "on"} disabled={push.busy} onChange={() => void push.toggle()} /></Row>
          : push.state === "loading" ? null : <div style={{ padding: "10px 0" }}><Note>{push.state === "missing" ? "This browser can't show alerts. Everything still lands in Activity." : "Alerts are not available for this account yet. Everything still lands in Activity."}</Note></div>}
        {KINDS.map(({ kind, title }) => <Row key={kind} title={title}><Switch label={title} on={(prefs.alerts as Partial<Record<Kind, boolean>>)[kind] ?? true} onChange={(on) => void save({ alerts: { [kind]: on } })} /></Row>)}
      </Rows>
      <Rows label="Quiet hours">
        <Row title="Hold alerts overnight" sub="Payments and failures still reach you"><Switch label="Hold alerts overnight" on={quiet.enabled} onChange={(on) => void save({ quiet_hours: { enabled: on } })} /></Row>
        {quiet.enabled ? <div style={grid}><Field label="From"><Input {...time(quiet.start, (start) => void save({ quiet_hours: { start } }))} /></Field><Field label="Until"><Input {...time(quiet.end, (end) => void save({ quiet_hours: { end } }))} /></Field></div> : null}
      </Rows>
      <Rows label="Daily summary">
        <Row title="One summary a day" sub="What got done and what waits for you"><Switch label="One summary a day" on={digest.enabled} onChange={(on) => void save({ digest: { enabled: on } })} /></Row>
        {digest.enabled ? <><div style={grid}><Field label="At"><Input {...time(digest.time, (next) => void save({ digest: { time: next } }))} /></Field></div>
          {data.digest_channels.includes("email") || digest.channel === "email" ? <Row title="Also by email" sub="To the address you confirmed"><Switch label="Also by email" on={digest.channel === "email"} onChange={(on) => void save({ digest: { channel: on ? "email" : "in_app" } })} /></Row> : null}</> : null}
      </Rows>
      <div style={{ marginTop: 14, maxWidth: 320 }}><Field label="Your time zone"><Select value={prefs.timezone} onChange={(event) => void save({ timezone: event.target.value })}>{timeZoneOptions(prefs.timezone).map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}</Select></Field></div>
    </div>
  );
}
