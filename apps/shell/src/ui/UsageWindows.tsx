"use client";

import * as React from "react";
import { locale } from "@/lib/plan-format";
import { t as st } from "@/lib/i18n/screens/panels-b";
import { getCustomerExtraUsage, getExtraUsage, getUsageWindows, setCustomerExtraUsage, setExtraUsage, startCustomerTopup, type ExtraUsage, type UsageWindows } from "@/lib/api/billing";
import { formatCount, formatUsd } from "@/lib/plan-format";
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

/** `person` is set for a signed-up person, who also buys here; the organisation buys under Card and invoices. */
function Extra({ session, saved, person }: { session: SessionCredentials; saved: ExtraUsage; person: string | null }) {
  const [on, setOn] = React.useState(saved.enabled === true), [limit, setLimit] = React.useState(saved.monthly_limit_usd ? String(saved.monthly_limit_usd) : "");
  const [busy, setBusy] = React.useState(false), [said, setSaid] = React.useState("");
  const amount = Number(limit), valid = Number.isFinite(amount) && amount >= 1 && amount <= 100_000;
  const save = async (next: boolean) => {
    if (next && !valid) { setSaid(st("panelsB.plan.extraNeedsLimit")); return; }
    setBusy(true); setSaid("");
    const limitUsd = valid ? amount : undefined;
    try { await (person ? setCustomerExtraUsage(person, session, next, limitUsd) : setExtraUsage(session, next, limitUsd)); setOn(next); }
    catch (cause) { setSaid(plainError(cause, st("panelsB.plan.saveFail"))); }
    setBusy(false);
  };
  const buy = async (credits: number) => {
    setBusy(true); setSaid("");
    try { const url = await startCustomerTopup(person!, session, credits, window.location.href); if (url) window.location.assign(url); else setSaid(st("panelsB.plan.nothingCharged", { off: st("panelsB.plan.paymentsOff") })); }
    catch (cause) { setSaid(plainError(cause, st("panelsB.plan.pageFail"))); }
    setBusy(false);
  };
  return (
    <div className="n-stack">
      <div className="n-line"><strong>{st("panelsB.plan.extraTitle")}</strong><span className="n-push"><Switch label={st("panelsB.plan.extraTitle")} on={on} disabled={busy} onChange={(next) => void save(next)} /></span></div>
      <p className="n-grey n-small">{st("panelsB.plan.extraHint")}</p>
      <Field label={st("panelsB.plan.extraLimit")}><Input inputMode="decimal" value={limit} onChange={(event) => setLimit(event.target.value)} /></Field>
      {on ? <div><Button tone="line" busy={busy} disabled={!valid} onClick={() => void save(true)}>{st("panelsB.plan.extraSave")}</Button></div> : null}
      <p className="n-grey n-small">{st("panelsB.plan.extraSpent", { spent: (saved.spent_this_month_usd ?? 0).toFixed(2), balance: saved.balance_credits ?? 0 })}</p>
      {person && saved.topups?.length ? <div className="n-line" style={{ flexWrap: "wrap", gap: 8 }}>{saved.topups.map((pack) => <Button key={pack.credits} tone="line" disabled={busy} onClick={() => void buy(pack.credits)}>{st("panelsB.plan.buyCredits", { count: formatCount(pack.credits), price: formatUsd(pack.usd) })}</Button>)}</div> : null}
      {said ? <Note tone="warn">{said}</Note> : null}
    </div>
  );
}

/** Included usage: the share used and when it refills, and the extra-usage switch for those who pay for the account.
 *  Shows nothing while the server keeps the old pricing. */
export function IncludedUsage({ spaceId, rootId, session }: { spaceId: string; rootId: string; session: SessionCredentials }) {
  const { data } = useLoad(() => getUsageWindows(spaceId, session).catch(() => null), [spaceId]);
  // A signed-up person has their own switch; the organisation's is refused to them, and theirs to everyone else.
  const extra = useLoad(async () => {
    const own = await getCustomerExtraUsage(rootId, session).catch(() => null);
    if (own) return { saved: own, person: rootId };
    const team = await getExtraUsage(session).catch(() => null);
    return team ? { saved: team, person: null } : null;
  }, [rootId]);
  if (!data?.available) return null;
  const near = nearWindow(data);
  return (
    <div className="n-stack" style={{ marginTop: 16 }}>
      <strong>{st("panelsB.plan.included")}</strong>
      {near ? <Note tone={near.used_percent >= 100 && !data.credits_cover ? "bad" : "warn"}>{warning(data, near)}</Note> : null}
      {(data.windows ?? []).map((window) => { const name = st(window.kind === "5h" ? "panelsB.plan.fiveHours" : "panelsB.plan.week"); return (
        <div key={window.kind}><div className="n-line"><span>{name}</span><span className="n-push n-grey">{st("panelsB.plan.windowUsed", { percent: window.used_percent, when: fromNow(window.resets_at) })}</span></div>
          <div style={{ marginTop: 6 }}><Bar label={name} value={window.used_percent} color={window.used_percent >= 100 ? "var(--ring-fail)" : window.used_percent >= NEAR_PERCENT ? "var(--t-orange)" : undefined} /></div></div>); })}
      {extra.data?.saved.available ? <Extra session={session} saved={extra.data.saved} person={extra.data.person} /> : null}
    </div>
  );
}
