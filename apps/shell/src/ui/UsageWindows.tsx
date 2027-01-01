"use client";

import * as React from "react";
import { locale } from "@/lib/plan-format";
import { t as st } from "@/lib/i18n/screens/panels-b";
import { getExtraUsage, getUsageWindows, setExtraUsage, type ExtraUsage, type UsageWindows } from "@/lib/api/billing";
import type { SessionCredentials } from "@/lib/api/core";
import { Bar, Button, Field, Input, Note, plainError, Switch, useLoad } from "./kit";

/** Where the account is warned, as a share of what is open to it, before anything stops. */
export const NEAR_PERCENT = 80;

function fromNow(iso: string, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((Date.parse(iso) - now) / 60_000));
  const [value, unit] = minutes < 60 ? [minutes, "minute" as const] : minutes < 48 * 60 ? [Math.round(minutes / 60), "hour" as const] : [Math.round(minutes / 1_440), "day" as const];
  return new Intl.RelativeTimeFormat(locale(), { numeric: "always" }).format(value, unit);
}

/** The fuller of the two windows, when it is near or past its end. */
export function nearWindow(data: UsageWindows | null | undefined) {
  if (!data?.available || data.unlimited) return null;
  return (data.windows ?? []).filter((window) => window.used_percent >= NEAR_PERCENT)
    .sort((a, b) => b.used_percent - a.used_percent || b.resets_at.localeCompare(a.resets_at))[0] ?? null;
}

const warning = (data: UsageWindows, window: NonNullable<ReturnType<typeof nearWindow>>) => {
  const when = fromNow(window.resets_at);
  if (window.used_percent < 100) return st("panelsB.plan.windowNear", { percent: window.used_percent, when });
  return st(data.credits_cover ? "panelsB.plan.windowCredits" : "panelsB.plan.windowFull", { when });
};

/** One line above the chat box, only once included usage is nearly gone. Asked again after each reply. */
export function NearLimit({ spaceId, session, turn }: { spaceId: string; session: SessionCredentials; turn: number }) {
  const { data } = useLoad(() => getUsageWindows(spaceId, session).catch(() => null), [spaceId, turn]);
  const window = nearWindow(data);
  return data && window ? <span className="n-status" role="status">{warning(data, window)}</span> : null;
}

function Extra({ session, saved }: { session: SessionCredentials; saved: ExtraUsage }) {
  const [on, setOn] = React.useState(saved.enabled === true), [limit, setLimit] = React.useState(saved.monthly_limit_usd ? String(saved.monthly_limit_usd) : "");
  const [busy, setBusy] = React.useState(false), [said, setSaid] = React.useState("");
  const amount = Number(limit), valid = Number.isFinite(amount) && amount >= 1 && amount <= 100_000;
  const save = async (next: boolean) => {
    if (next && !valid) { setSaid(st("panelsB.plan.extraNeedsLimit")); return; }
    setBusy(true); setSaid("");
    try { await setExtraUsage(session, next, valid ? amount : undefined); setOn(next); }
    catch (cause) { setSaid(plainError(cause, st("panelsB.plan.saveFail"))); }
    setBusy(false);
  };
  return (
    <div className="n-stack">
      <div className="n-line"><strong>{st("panelsB.plan.extraTitle")}</strong><span className="n-push"><Switch label={st("panelsB.plan.extraTitle")} on={on} disabled={busy} onChange={(next) => void save(next)} /></span></div>
      <p className="n-grey n-small">{st("panelsB.plan.extraHint")}</p>
      <Field label={st("panelsB.plan.extraLimit")}><Input inputMode="decimal" value={limit} onChange={(event) => setLimit(event.target.value)} /></Field>
      {on ? <div><Button tone="line" busy={busy} disabled={!valid} onClick={() => void save(true)}>{st("panelsB.plan.extraSave")}</Button></div> : null}
      <p className="n-grey n-small">{st("panelsB.plan.extraSpent", { spent: (saved.spent_this_month_usd ?? 0).toFixed(2), balance: saved.balance_credits ?? 0 })}</p>
      {said ? <Note tone="warn">{said}</Note> : null}
    </div>
  );
}

/** Included usage: the share used and when it refills, and the extra-usage switch for those who pay for the account.
 *  Shows nothing while the server keeps the old pricing. */
export function IncludedUsage({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { data } = useLoad(() => getUsageWindows(spaceId, session).catch(() => null), [spaceId]);
  // Refused for a sign-in that doesn't pay for the account; there is then no switch to show.
  const extra = useLoad(() => getExtraUsage(session).catch(() => null), [spaceId]);
  if (!data?.available) return null;
  const near = nearWindow(data);
  return (
    <div className="n-stack" style={{ marginTop: 16 }}>
      <strong>{st("panelsB.plan.included")}</strong>
      {near ? <Note tone={near.used_percent >= 100 && !data.credits_cover ? "bad" : "warn"}>{warning(data, near)}</Note> : null}
      {(data.windows ?? []).map((window) => { const name = st(window.kind === "5h" ? "panelsB.plan.fiveHours" : "panelsB.plan.week"); return (
        <div key={window.kind}><div className="n-line"><span>{name}</span><span className="n-push n-grey">{st("panelsB.plan.windowUsed", { percent: window.used_percent, when: fromNow(window.resets_at) })}</span></div>
          <div style={{ marginTop: 6 }}><Bar label={name} value={window.used_percent} color={window.used_percent >= 100 ? "var(--ring-fail)" : window.used_percent >= NEAR_PERCENT ? "var(--t-orange)" : undefined} /></div></div>); })}
      {extra.data?.available ? <Extra session={session} saved={extra.data} /> : null}
    </div>
  );
}
