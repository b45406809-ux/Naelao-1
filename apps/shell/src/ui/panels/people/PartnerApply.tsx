"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { applyAsPartner, getPartnerAccount } from "@/lib/api/partner-clients";
import type { SessionCredentials } from "@/lib/api";
import { Button, Field, Input, Loading, More, Note, Select, TextArea, plainError, useLoad } from "../../kit";

// Law, finance and health are left out until the payment company confirms what is allowed (spec Part 33).
const FIELDS = [["agency", () => t("panelsB.cli.agency")], ["accounting", () => t("panelsB.cli.accounting")], ["marketing", () => t("panelsB.cli.marketing")],
  ["sales", () => t("panelsB.cli.sales")], ["operations", () => t("panelsB.cli.operations")], ["software", () => t("panelsB.cli.software")], ["other", () => t("panelsB.cli.other")]] as const;

/** Where a Space that is not yet an approved partner applies, or sees how its application stands. */
export function PartnerApply({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const account = useLoad(() => getPartnerAccount(spaceId, session).then((value) => ({ value })), [spaceId]);
  const [form, setForm] = React.useState({ name: "", country: "", field: "agency", offering: "", experience: "" });
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState("");
  if (!account.data) return account.error ? null : <Loading rows={1} />;
  const status = account.data.value?.status;
  if (status === "applied") return <Note>{t("panelsB.cli.waiting")}</Note>;
  if (status === "approved") return <Note tone="good">{t("panelsB.cli.approved")}</Note>;
  if (status === "suspended") return <Note tone="warn">{t("panelsB.cli.suspended")}</Note>;
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const value = event.target.value;
    setForm((now) => ({ ...now, [key]: key === "country" ? value.toUpperCase() : value }));
  };
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError("");
    try { await applyAsPartner(spaceId, session, form); await account.reload(); } catch (cause) { setError(plainError(cause)); } finally { setBusy(false); }
  };
  return (
    <>
      {status === "rejected" ? <Note>{t("panelsB.cli.refused")}</Note> : null}
      <More title={t("panelsB.cli.apply")}>
        <form className="n-stack" onSubmit={(event) => void send(event)}>
          <Field label={t("panelsB.cli.bizName")}><Input value={form.name} maxLength={80} required onChange={set("name")} /></Field>
          <Field label={t("panelsB.cli.country")}><Input value={form.country} maxLength={2} pattern="[A-Z]{2}" required autoCapitalize="characters" onChange={set("country")} /></Field>
          <Field label={t("panelsB.cli.field")}><Select value={form.field} onChange={set("field")}>{FIELDS.map(([id, label]) => <option key={id} value={id}>{label()}</option>)}</Select></Field>
          <Field label={t("panelsB.cli.sell")}><TextArea value={form.offering} maxLength={1000} rows={2} required onChange={set("offering")} /></Field>
          <Field label={t("panelsB.cli.exp")}><TextArea value={form.experience} maxLength={2000} rows={3} required onChange={set("experience")} /></Field>
          {error ? <Note tone="bad">{error}</Note> : null}
          <Button type="submit" disabled={busy}>{t("panelsB.cli.send2")}</Button>
        </form>
      </More>
    </>
  );
}
