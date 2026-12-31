"use client";

// What this Space's bots may spend and send, whoever says yes.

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
    limits.maxAmountMinor === undefined ? "" : `Pay at most ${(limits.maxAmountMinor / 100).toFixed(2)} ${limits.currency ?? "USD"} at a time`,
    limits.maxMessagesPerDay === undefined ? "" : `Send at most ${limits.maxMessagesPerDay} messages a day`,
    lists.length ? `Write only to ${lists.slice(0, 2).join(", ")}${lists.length > 2 ? ` and ${lists.length - 2} more` : ""}` : "",
    limits.quietHours ? `Send nothing from ${limits.quietHours.start} to ${limits.quietHours.end}` : "",
  ].filter(Boolean);
}

export function Limits({ spaceId, session, canEdit }: { spaceId: string; session: SessionCredentials; canEdit: boolean }) {
  const { say, confirm } = useFeedback();
  const { data, error, reload, setData } = useLoad(() => getActionLimits(spaceId, session), [spaceId]);
  const [form, setForm] = React.useState<LimitsForm | null>(null);
  const [problem, setProblem] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setForm(data ? formFromLimits(data) : null), [data]);
  if (error) return <Failed onRetry={() => void reload()}>The limits did not load. {error}</Failed>;
  if (!data || !form) return <Loading />;
  const changed = JSON.stringify(form) !== JSON.stringify(formFromLimits(data));
  const save = async (limits: ActionLimits) => {
    setBusy(true);
    try { setData(await saveActionLimits(spaceId, session, limits, false)); say(t("t.limitsSaved")); } catch (cause) {
      if (cause instanceof ApiError && cause.errorCode === "confirmation_required") confirm({ title: "Loosen the limits?", text: "This lets your bots do more than before.", yes: "Loosen them", run: async () => { setData(await saveActionLimits(spaceId, session, limits, true)); say(t("t.limitsSaved")); } });
      else setProblem(refused(cause) ? "Only an owner or admin can change the limits." : plainError(cause));
    } finally { setBusy(false); }
  };
  const props = (key: keyof LimitsForm) => ({ value: form[key], disabled: !canEdit || busy, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setProblem(""); setForm({ ...form, [key]: event.target.value }); } });
  const two: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 };
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); const limits = limitsFromForm(form, data.quietHours?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone); if (typeof limits === "string") setProblem(limits); else void save(limits); }}>
      <p className="n-lead">Bots can&apos;t go past these, even when you say yes. Empty means no limit.</p>
      <div style={two}><Field label="Largest single payment"><Input inputMode="decimal" placeholder="No limit" {...props("amount")} /></Field><Field label="Currency"><Input maxLength={3} {...props("currency")} /></Field></div>
      <Field label="Messages a day"><Input inputMode="numeric" placeholder="No limit" {...props("perDay")} /></Field>
      <div style={two}><Field label="Only write to these people" hint="One email address or number per line"><TextArea rows={3} placeholder="Anyone" {...props("recipients")} /></Field><Field label="And anyone at these companies" hint="The part after the @, one per line"><TextArea rows={3} placeholder="example.com" {...props("domains")} /></Field></div>
      <div style={two}><Field label="Send nothing from"><Input type="time" {...props("quietStart")} /></Field><Field label="Until"><Input type="time" {...props("quietEnd")} /></Field></div>
      {problem ? <Note tone="bad">{problem}</Note> : null}
      {canEdit ? <Button type="submit" tone="dark" size="big" busy={busy} disabled={!changed} style={{ alignSelf: "flex-start" }}>Save limits</Button> : <p className="n-grey n-small">Only an owner or admin can change these.</p>}
    </form>
  );
}
