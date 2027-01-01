"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { assistantMailAttachment, type AssistantMailAttachment, type SessionCredentials } from "@/lib/api";
import { Button, Dialog, Failed, Field, Input, Loading, Pill, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../../kit";
import { moment, Problem, saveFile, useAct, useCall, type Where } from "../common";
import { incoming, mailStatus, type MailItem } from "./items";

interface Scope { spaceId: string; session: SessionCredentials }
const size = (bytes: number | null) => bytes === null ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const Body = ({ children }: { children: string }) => <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{children || st("bots.noText")}</p>;

export function MailMessage({ spaceId, session, item, onReply, onChange }: Scope & { item: MailItem; onReply: (to: string, subject: string) => void; onChange: () => Promise<void> }) {
  const { mail, botId } = item;
  const call = useCall({ spaceId, session, projectId: botId });
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(async () => (await call<{ body?: { text?: string; attachments?: AssistantMailAttachment[] } }>("message", { id: mail.id })).body ?? {}, [call, mail.id]);
  const draft = mail.status === "draft" || mail.status === "approved", came = incoming(mail);
  const send = () => confirm({ title: st("bots.sendThisQ", { recipient: mail.recipient }), text: st("bots.goesNow"), yes: st("bots.send"), run: async () => {
    if (mail.status === "draft") await call("approve", { id: mail.id }, true);
    try { await call("send", { id: mail.id }, true); } finally { await onChange(); }
    say(t("t.sent"));
  } });
  return (
    <>
      <div><h3>{mail.subject || st("bots.noSubject")}</h3><p className="n-small n-grey" style={{ overflowWrap: "anywhere" }}>{came ? st("bots.fromX", { sender: mail.sender }) : st("bots.toX", { recipient: mail.recipient })}, {moment(mail.created_at)}</p></div>
      {mailStatus(mail.status) && <div className="n-line"><Pill {...(draft ? { tone: "orange" as const } : {})}>{mailStatus(mail.status)}</Pill></div>}
      {failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : !data ? <Loading rows={3} /> : <>
        <Body>{data.text ?? ""}</Body>
        <Files where={{ spaceId, session, projectId: botId }} messageId={mail.id} files={data.attachments ?? []} />
      </>}
      {draft && <div className="n-line"><Button tone="dark" onClick={send}>{st("bots.send")}</Button>{mail.status === "draft" && <Button tone="line" busy={busy === "ok"} onClick={() => void act("ok", async () => { await call("approve", { id: mail.id }, true); await onChange(); }, st("bots.apNotSent"))}>{st("bots.apLater")}</Button>}</div>}
      {came && /@/.test(mail.sender) && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => onReply(mail.sender, /^re:/i.test(mail.subject) ? mail.subject : `Re: ${mail.subject}`)}>{st("bots.writeBack")}</Button>}
      <Problem>{error}</Problem>
    </>
  );
}

function Files({ where, messageId, files }: { where: Where; messageId: string; files: AssistantMailAttachment[] }) {
  const { busy, error, act } = useAct();
  if (files.length === 0) return null;
  return <><Rows>{files.map((file) => <Row key={file.id} title={file.filename} sub={size(file.sizeBytes)}><Button size="small" tone="line" busy={busy === file.id} onClick={() => void act(file.id, async () => saveFile(await assistantMailAttachment(where.spaceId, where.session, { messageId, attachmentId: file.id, ...(where.projectId ? { projectId: where.projectId } : {}) }), file.filename), st("bots.downloaded"))}>{st("bots.download")}</Button></Row>)}</Rows><Problem>{error}</Problem></>;
}

/** Writes a draft. Sending is a second, separate step. */
export function NewEmail({ spaceId, session, bots, first, to: startTo = "", subject: startSubject = "", onClose, onDone }: Scope & { bots: Array<{ id: string | undefined; name: string }>; first: string | undefined; to?: string; subject?: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [from, setFrom] = React.useState(first ?? "");
  const [form, setForm] = React.useState({ to: startTo, subject: startSubject, text: "" });
  const call = useCall({ spaceId, session, projectId: from || undefined });
  const { busy, error, act } = useAct();
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  return (
    <Dialog title={st("bots.newEmail")} onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("draft", async () => { await call("draft", form, true); await onDone(); }, st("bots.draftInbox")); }}>
        {bots.length > 1 && <Field label={st("bots.from")}><Select value={from} onChange={(event) => setFrom(event.target.value)}>{bots.map((bot) => <option key={bot.id ?? ""} value={bot.id ?? ""}>{bot.name}</option>)}</Select></Field>}
        <Field label={st("bots.to")}><Input type="email" required value={form.to} onChange={(event) => set({ to: event.target.value })} /></Field>
        <Field label={st("bots.subject")}><Input value={form.subject} onChange={(event) => set({ subject: event.target.value })} /></Field>
        <Field label={st("bots.message")}><TextArea rows={7} required value={form.text} onChange={(event) => set({ text: event.target.value })} /></Field>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("bots.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!form.to.trim() || !form.text.trim()}>{st("bots.saveDraft")}</Button></div>
      </form>
    </Dialog>
  );
}

/** Work the owner sent by email. It starts only after a yes here. */
export function MailedWork({ onRead, ...where }: Where & { onRead?: () => void }) {
  const call = useCall(where);
  const { data, reload } = useLoad(async () => (await call<{ data: Array<{ id: string; message_id: string; status: string }> }>("commands").catch(() => ({ data: [] }))).data.filter((one) => one.status === "pending"), [call]);
  const { busy, error, act } = useAct();
  const [open, setOpen] = React.useState<string | null>(null);
  if (!data?.length) return null;
  return <><Rows label={st("bots.workMail")}>{data.map((one) => <React.Fragment key={one.id}>
    <Row title={st("bots.startWorkQ")} sub={st("bots.startWork.b")}>
      <Button size="small" onClick={() => setOpen(open === one.id ? null : one.id)}>{open === one.id ? st("bots.close") : st("bots.read")}</Button>
      <Button size="small" tone="line" busy={busy === one.id} onClick={() => void act(one.id, async () => { await call("approve-command", { id: one.id }, true); await reload(); onRead?.(); }, st("bots.started"))}>{st("bots.start")}</Button>
    </Row>
    {open === one.id && <Command where={where} id={one.message_id} />}
  </React.Fragment>)}</Rows><Problem>{error}</Problem></>;
}
function Command({ where, id }: { where: Where; id: string }) {
  const call = useCall(where);
  const { data, error } = useLoad(async () => (await call<{ body?: { text?: string; attachments?: AssistantMailAttachment[] } }>("message", { id })).body ?? {}, [call, id]);
  return <div className="n-stack" style={{ padding: "6px 0 14px" }}>{error ? <Problem>{error}</Problem> : !data ? <Loading rows={2} /> : <><Body>{data.text ?? ""}</Body><Files where={where} messageId={id} files={data.attachments ?? []} /></>}</div>;
}
