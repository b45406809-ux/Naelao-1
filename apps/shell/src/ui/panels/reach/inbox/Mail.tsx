"use client";

import * as React from "react";
import { assistantMailAttachment, type AssistantMailAttachment, type SessionCredentials } from "@/lib/api";
import { normalizeManagedServiceAttachment, type ManagedServiceAttachment } from "@/lib/managed-service-attachments";
import { Button, Dialog, Failed, Field, Input, Loading, Note, Pill, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../../kit";
import { moment, Problem, saveFile, useAct, useCall, type Where } from "../common";
import { incoming, mailStatus, readOther, type MailItem, type OtherItem } from "./items";
import { agentMail, type Account } from "./useInbox";

interface Scope { spaceId: string; session: SessionCredentials }
const size = (bytes: number | null) => bytes === null ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const Body = ({ children }: { children: string }) => <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{children || "This message has no text."}</p>;

export function MailMessage({ spaceId, session, item, onReply, onChange }: Scope & { item: MailItem; onReply: (to: string, subject: string) => void; onChange: () => Promise<void> }) {
  const { mail, botId } = item;
  const call = useCall({ spaceId, session, projectId: botId });
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(async () => (await call<{ body?: { text?: string; attachments?: AssistantMailAttachment[] } }>("message", { id: mail.id })).body ?? {}, [call, mail.id]);
  const draft = mail.status === "draft" || mail.status === "approved", came = incoming(mail);
  const send = () => confirm({ title: `Send this to ${mail.recipient}?`, text: "It goes out right away.", yes: "Send", run: async () => {
    if (mail.status === "draft") await call("approve", { id: mail.id }, true);
    try { await call("send", { id: mail.id }, true); } finally { await onChange(); }
    say("Sent");
  } });
  return (
    <>
      <div><h3>{mail.subject || "No subject"}</h3><p className="n-small n-grey" style={{ overflowWrap: "anywhere" }}>{came ? `From ${mail.sender}` : `To ${mail.recipient}`}, {moment(mail.created_at)}</p></div>
      {mailStatus(mail.status) && <div className="n-line"><Pill {...(draft ? { tone: "orange" as const } : {})}>{mailStatus(mail.status)}</Pill></div>}
      {failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : !data ? <Loading rows={3} /> : <>
        <Body>{data.text ?? ""}</Body>
        <Files where={{ spaceId, session, projectId: botId }} messageId={mail.id} files={data.attachments ?? []} />
      </>}
      {draft && <div className="n-line"><Button tone="dark" onClick={send}>Send</Button>{mail.status === "draft" && <Button tone="line" busy={busy === "ok"} onClick={() => void act("ok", async () => { await call("approve", { id: mail.id }, true); await onChange(); }, "Approved. It hasn't been sent yet.")}>Approve, send later</Button>}</div>}
      {came && /@/.test(mail.sender) && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => onReply(mail.sender, /^re:/i.test(mail.subject) ? mail.subject : `Re: ${mail.subject}`)}>Write back</Button>}
      <Problem>{error}</Problem>
    </>
  );
}

function Files({ where, messageId, files }: { where: Where; messageId: string; files: AssistantMailAttachment[] }) {
  const { busy, error, act } = useAct();
  if (files.length === 0) return null;
  return <><Rows>{files.map((file) => <Row key={file.id} title={file.filename} sub={size(file.sizeBytes)}><Button size="small" tone="line" busy={busy === file.id} onClick={() => void act(file.id, async () => saveFile(await assistantMailAttachment(where.spaceId, where.session, { messageId, attachmentId: file.id, ...(where.projectId ? { projectId: where.projectId } : {}) }), file.filename), "Downloaded")}>Download</Button></Row>)}</Rows><Problem>{error}</Problem></>;
}

export function OtherMessage({ spaceId, session, item, account }: Scope & { item: OtherItem; account: Account | undefined }) {
  const { message } = item;
  const { data, error, reload } = useLoad(async () => { if (!account) throw new Error("This inbox isn't connected any more."); return readOther(await agentMail(spaceId, session, account, "agentmail.read", { messageId: message.messageId })); }, [spaceId, session, account?.id, message.key]);
  const [file, setFile] = React.useState<ManagedServiceAttachment | null>(null);
  const { busy, error: problem, act } = useAct();
  return (
    <>
      <div><h3>{item.title}</h3><p className="n-small n-grey" style={{ overflowWrap: "anywhere" }}>From {message.sender || "an unknown sender"}{item.at ? `, ${moment(item.at)}` : ""}</p></div>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={3} /> : <>
        <Body>{data.text}</Body>
        {data.files.length > 0 && <Rows>{data.files.map((one) => <Row key={one.id} title={one.name}><Button size="small" tone="line" busy={busy === one.id} onClick={() => void act(one.id, async () => { setFile(null); setFile(normalizeManagedServiceAttachment(await agentMail(spaceId, session, account!, "agentmail.attachment", { messageId: message.messageId, attachmentId: one.id }))); })}>Get it</Button></Row>)}</Rows>}
      </>}
      {file && (file.tooLarge ? <Note tone="warn">{file.filename} is over 20 MB, so it can&apos;t be opened here.</Note> : file.expired || !file.downloadUrl ? <Note tone="warn">The link to {file.filename} no longer works. Get it again.</Note>
        : <Note><a href={file.downloadUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open {file.filename}</a>{file.sizeBytes === null ? "" : `, ${size(file.sizeBytes)}`}</Note>)}
      <Problem>{problem}</Problem>
    </>
  );
}

/** Writes a draft. Sending is a second, separate step. */
export function NewEmail({ spaceId, session, bots, first, to: startTo = "", subject: startSubject = "", onClose, onDone }: Scope & { bots: Array<{ id: string | undefined; name: string }>; first: string | undefined; to?: string; subject?: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [from, setFrom] = React.useState(first ?? "");
  const [form, setForm] = React.useState({ to: startTo, subject: startSubject, text: "" });
  const call = useCall({ spaceId, session, projectId: from || undefined });
  const { busy, error, act } = useAct();
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  return (
    <Dialog title="New email" onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("draft", async () => { await call("draft", form, true); await onDone(); }, "Draft saved. It waits in the inbox until you send it."); }}>
        {bots.length > 1 && <Field label="From"><Select value={from} onChange={(event) => setFrom(event.target.value)}>{bots.map((bot) => <option key={bot.id ?? ""} value={bot.id ?? ""}>{bot.name}</option>)}</Select></Field>}
        <Field label="To"><Input type="email" required value={form.to} onChange={(event) => set({ to: event.target.value })} /></Field>
        <Field label="Subject"><Input value={form.subject} onChange={(event) => set({ subject: event.target.value })} /></Field>
        <Field label="Message"><TextArea rows={7} required value={form.text} onChange={(event) => set({ text: event.target.value })} /></Field>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!form.to.trim() || !form.text.trim()}>Save draft</Button></div>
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
  return <><Rows label="Work you sent by email">{data.map((one) => <React.Fragment key={one.id}>
    <Row title="Start this work?" sub="Read it first if you're not sure you sent it">
      <Button size="small" onClick={() => setOpen(open === one.id ? null : one.id)}>{open === one.id ? "Close" : "Read"}</Button>
      <Button size="small" tone="line" busy={busy === one.id} onClick={() => void act(one.id, async () => { await call("approve-command", { id: one.id }, true); await reload(); onRead?.(); }, "Started")}>Start</Button>
    </Row>
    {open === one.id && <Command where={where} id={one.message_id} />}
  </React.Fragment>)}</Rows><Problem>{error}</Problem></>;
}
function Command({ where, id }: { where: Where; id: string }) {
  const call = useCall(where);
  const { data, error } = useLoad(async () => (await call<{ body?: { text?: string; attachments?: AssistantMailAttachment[] } }>("message", { id })).body ?? {}, [call, id]);
  return <div className="n-stack" style={{ padding: "6px 0 14px" }}>{error ? <Problem>{error}</Problem> : !data ? <Loading rows={2} /> : <><Body>{data.text ?? ""}</Body><Files where={where} messageId={id} files={data.attachments ?? []} /></>}</div>;
}
