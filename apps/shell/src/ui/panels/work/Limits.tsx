"use client";

// What this Space's bots may spend and send, whoever says yes.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { formFromLimits, limitsFromForm, type LimitsForm } from "@/lib/action-limits-form";
import { getActionLimits, saveActionLimits, type ActionLimits, type SessionCredentials } from "@/lib/api";
import { ApiError } from "@/lib/request";
import { Button, Failed, Field, Input, Loading, Note, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { refused } from "./parts";

export function limitLines(limits: ActionLimits): string[] {
  const lists = [...(limits.recipientAllowlist ?? []), ...(limits.domainsAllowlist ?? [])];
  return [
    limits.maxAmountMinor === undefined ? "" : st("people.lim.pay", { amount: (limits.maxAmountMinor / 100).toFixed(2), currency: limits.currency ?? "USD" }),
    limits.maxMessagesPerDay === undefined ? "" : st("people.lim.send", { n: limits.maxMessagesPerDay }),
    lists.length ? st(lists.length > 2 ? "people.lim.writeOnlyMore" : "people.lim.writeOnly", { list: lists.slice(0, 2).join(", "), more: lists.length - 2 }) : "",
    limits.quietHours ? st("people.lim.quiet", { start: limits.quietHours.start, end: limits.quietHours.end }) : "",
  ].filter(Boolean);
}

export function Limits({ spaceId, session, canEdit }: { spaceId: string; session: SessionCredentials; canEdit: boolean }) {
  const { say, confirm } = useFeedback();
  const { data, error, reload, setData } = useLoad(() => getActionLimits(spaceId, session), [spaceId]);
  const [form, setForm] = React.useState<LimitsForm | null>(null);
  const [problem, setProblem] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setForm(data ? formFromLimits(data) : null), [data]);
  if (error) return <Failed onRetry={() => void reload()}>{st("people.lim.failed")} {error}</Failed>;
  if (!data || !form) return <Loading />;
  const changed = JSON.stringify(form) !== JSON.stringify(formFromLimits(data));
  const save = async (limits: ActionLimits) => {
    setBusy(true);
    try { setData(await saveActionLimits(spaceId, session, limits, false)); say(t("t.limitsSaved")); } catch (cause) {
      if (cause instanceof ApiError && cause.errorCode === "confirmation_required") confirm({ title: st("people.lim.loosenTitle"), text: st("people.lim.loosenText"), yes: st("people.lim.loosenYes"), run: async () => { setData(await saveActionLimits(spaceId, session, limits, true)); say(t("t.limitsSaved")); } });
      else setProblem(refused(cause) ? st("people.lim.onlyAdmin") : plainError(cause));
    } finally { setBusy(false); }
  };
  const props = (key: keyof LimitsForm) => ({ value: form[key], disabled: !canEdit || busy, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setProblem(""); setForm({ ...form, [key]: event.target.value }); } });
  const two: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 };
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); const limits = limitsFromForm(form, data.quietHours?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone); if (typeof limits === "string") setProblem(limits); else void save(limits); }}>
      <p className="n-lead">{st("people.lim.intro")}</p>
      <div style={two}><Field label={st("people.lim.payment")}><Input inputMode="decimal" placeholder={st("people.lim.noLimit")} {...props("amount")} /></Field><Field label={st("people.lim.currency")}><Input maxLength={3} {...props("currency")} /></Field></div>
      <Field label={st("people.lim.perDay")}><Input inputMode="numeric" placeholder={st("people.lim.noLimit")} {...props("perDay")} /></Field>
      <div style={two}><Field label={st("people.lim.people")} hint={st("people.lim.peopleHint")}><TextArea rows={3} placeholder={st("people.lim.anyone")} {...props("recipients")} /></Field><Field label={st("people.lim.companies")} hint={st("people.lim.companiesHint")}><TextArea rows={3} placeholder="example.com" {...props("domains")} /></Field></div>
      <div style={two}><Field label={st("people.lim.from")}><Input type="time" {...props("quietStart")} /></Field><Field label={st("people.alert.until")}><Input type="time" {...props("quietEnd")} /></Field></div>
      {problem ? <Note tone="bad">{problem}</Note> : null}
      {canEdit ? <Button type="submit" tone="dark" size="big" busy={busy} disabled={!changed} style={{ alignSelf: "flex-start" }}>{st("people.lim.save")}</Button> : <p className="n-grey n-small">{st("people.lim.onlyAdminThese")}</p>}
    </form>
  );
}
