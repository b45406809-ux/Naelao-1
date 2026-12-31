"use client";

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import type { AssistantMailbox } from "@/lib/api";
import { Button, Field, Input, More, Note, Row, Rows, Switch, TextArea } from "../../../kit";
import { CopyText, moment, Problem, useAct, useCall, type Where } from "../common";

type Autonomy = NonNullable<AssistantMailbox["autonomy"]>;
export function Email({ mailbox, onChange, ...where }: Where & { mailbox: AssistantMailbox; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { busy, error, act } = useAct();
  const [marker, setMarker] = React.useState<{ subject_marker: string; expires_at: string } | null>(null);
  const rule = mailbox.autonomy;
  const [people, setPeople] = React.useState("");
  const [limit, setLimit] = React.useState("");
  React.useEffect(() => { setPeople((rule?.recipients ?? []).join("\n")); setLimit(String(rule?.dailySendLimit ?? "")); }, [rule]);
  const policy = (next: Partial<Autonomy>, done: string) => rule && act("policy", async () => { await call("set-policy", { policy: { ...rule, ...next } }, true); await onChange(); }, done);
  const list = people.split(/[\s,]+/).filter(Boolean);
  const address = mailbox.identity?.email_address;
  return (
    <div className="n-stack">
      {address ? <CopyText text={address} label={t("bots.copyEmail")} /> : <Note>{t("bots.noEmail")}</Note>}
      {rule && <Rows>
        <Row title={t("bots.askEmail")} sub={rule.mode === "approve" ? t("bots.askEmail.on") : t("bots.askEmail.off")}><Switch on={rule.mode === "approve"} disabled={busy !== null} label={t("bots.askEmail")} onChange={(on) => void policy({ mode: on ? "approve" : "standing" }, on ? t("bots.asksFirst") : t("bots.mayList"))} /></Row>
        <Row title={t("bots.ownEmail")} sub={t("bots.ownEmail.b")}><Button tone="line" busy={busy === "pair"} onClick={() => void act("pair", () => call("register-owner-contact", {}, true), t("bots.emailLinked"))}>{t("bots.link")}</Button></Row>
      </Rows>}
      {rule && <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void policy({ recipients: list, dailySendLimit: Math.min(1000, Math.max(1, Math.round(Number(limit)) || rule.dailySendLimit)) }, t("bots.saved")); }}>
        {rule.mode === "standing" && <Field label={t("bots.people.ok")} hint={t("bots.onePerLine")}><TextArea rows={3} value={people} onChange={(event) => setPeople(event.target.value)} /></Field>}
        <Field label={t("bots.mostEmails")} hint={t("bots.mostEmails.h")}><Input type="number" min={1} max={1000} value={limit} onChange={(event) => setLimit(event.target.value)} style={{ maxWidth: 140 }} /></Field>
        {(list.join() !== rule.recipients.join() || Number(limit) !== rule.dailySendLimit) && <Button tone="dark" type="submit" busy={busy === "policy"} style={{ alignSelf: "flex-start" }}>{t("bots.save")}</Button>}
      </form>}
      <Problem>{error}</Problem>
      <More title={t("bots.mailWork")}>
        <p className="n-grey">{t("bots.mailWork.p")}</p>
        {marker ? <><CopyText text={marker.subject_marker} label={t("bots.copyMark")} /><p className="n-small n-grey">{t("bots.worksUntil", { time: moment(marker.expires_at) })}</p></> : <Button tone="line" busy={busy === "mark"} style={{ alignSelf: "flex-start" }} onClick={() => void act("mark", async () => setMarker(await call("command-token", {}, true)))}>{t("bots.getMark")}</Button>}
      </More>
    </div>
  );
}
