"use client";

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
      {address ? <CopyText text={address} label="Copy the email address" /> : <Note>This Space has no email address yet. It appears here when setup is done.</Note>}
      {rule && <Rows>
        <Row title="Ask before every email" sub={rule.mode === "approve" ? "Drafts wait in the inbox for you" : "It writes on its own to the people below"}><Switch on={rule.mode === "approve"} disabled={busy !== null} label="Ask before every email" onChange={(on) => void policy({ mode: on ? "approve" : "standing" }, on ? "It asks first" : "It may write to the people on the list")} /></Row>
        <Row title="Your own email" sub="So it knows it's you who writes"><Button tone="line" busy={busy === "pair"} onClick={() => void act("pair", () => call("register-owner-contact", {}, true), "Your email is linked")}>Link</Button></Row>
      </Rows>}
      {rule && <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void policy({ recipients: list, dailySendLimit: Math.min(1000, Math.max(1, Math.round(Number(limit)) || rule.dailySendLimit)) }, "Saved"); }}>
        {rule.mode === "standing" && <Field label="People it may write to without asking" hint="One email address per line"><TextArea rows={3} value={people} onChange={(event) => setPeople(event.target.value)} /></Field>}
        <Field label="Most emails a day" hint="Nothing goes out after that"><Input type="number" min={1} max={1000} value={limit} onChange={(event) => setLimit(event.target.value)} style={{ maxWidth: 140 }} /></Field>
        {(list.join() !== rule.recipients.join() || Number(limit) !== rule.dailySendLimit) && <Button tone="dark" type="submit" busy={busy === "policy"} style={{ alignSelf: "flex-start" }}>Save</Button>}
      </form>}
      <Problem>{error}</Problem>
      <More title="Give it work by email">
        <p className="n-grey">Get a mark, put it in the subject of your next email to this address, and it knows the work comes from you. Each mark works once.</p>
        {marker ? <><CopyText text={marker.subject_marker} label="Copy the mark" /><p className="n-small n-grey">Works until {moment(marker.expires_at)}.</p></> : <Button tone="line" busy={busy === "mark"} style={{ alignSelf: "flex-start" }} onClick={() => void act("mark", async () => setMarker(await call("command-token", {}, true)))}>Get a mark</Button>}
      </More>
    </div>
  );
}
