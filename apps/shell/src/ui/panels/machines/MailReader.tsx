"use client";

import * as React from "react";
import type { ManagedServiceDashboard, SessionCredentials } from "@/lib/api";
import { normalizeManagedServiceAttachment } from "@/lib/managed-service-attachments";
import { Button, Dialog, Loading, Note, Row, Rows, SearchField, Select } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Problem, moment, useAct, useCall } from "../reach/common";
import { attachmentsIn, messageIn, messagesIn, rec, textOf, type Rec } from "./services";

const idOf = (message: Rec) => textOf(message, "message_id", "messageId", "id");

/** Search and read the mail in a connected AgentMail inbox. */
export function MailReader({ spaceId, session, accounts }: { spaceId: string; session: SessionCredentials; accounts: ManagedServiceDashboard["accounts"] }) {
  const { botById } = useShell();
  const [picked, setPicked] = React.useState("");
  const account = accounts.find((item) => item.id === picked) ?? accounts[0];
  const call = useCall({ spaceId, session, projectId: account?.projectId ?? undefined });
  const { busy, error, act } = useAct();
  const [query, setQuery] = React.useState("");
  const [list, setList] = React.useState<{ messages: Rec[]; next: string } | null>(null);
  const [open, setOpen] = React.useState<Rec | null>(null);
  const [file, setFile] = React.useState<ReturnType<typeof normalizeManagedServiceAttachment>>(null);
  if (!account) return null;
  const ask = async (operation: string, args: Record<string, unknown>) => (await call<{ result?: unknown }>("agentmail-operation", { connection_id: account.id, operation, args }, true)).result;
  const load = (page = "") => act("list", async () => {
    const words = query.trim(), result = await ask(words ? "agentmail.search" : "agentmail.inbox", { limit: 20, ...(words ? { query: words } : {}), ...(page ? { page_token: page } : {}) });
    setList((now) => ({ messages: [...(page && now ? now.messages : []), ...messagesIn(result)], next: textOf(rec(result) ?? {}, "next_page_token", "nextPageToken", "next_cursor") }));
  });
  return (
    <>
      {accounts.length > 1 && <Select aria-label="Inbox" value={account.id} onChange={(event) => { setPicked(event.target.value); setList(null); }}>{accounts.map((item) => <option key={item.id} value={item.id}>{item.projectId ? botById(item.projectId)?.name ?? "A bot" : "Space inbox"}, {item.id.slice(-6)}</option>)}</Select>}
      <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); void load(); }}><span style={{ flex: 1, minWidth: 0 }}><SearchField value={query} onChange={setQuery} placeholder="Search this inbox" /></span><Button type="submit" tone="line" busy={busy === "list"}>{query.trim() ? "Search" : "Show mail"}</Button></form>
      {!open && <Problem>{error}</Problem>}
      {list && (list.messages.length === 0 ? <span className="n-grey">No mail found.</span> : <Rows>{list.messages.map((message, index) => { const id = idOf(message); return (
        <Row key={id || index} title={textOf(message, "subject", "preview", "snippet") || "No subject"} sub={[textOf(message, "from", "sender", "from_address"), moment(textOf(message, "created_at", "timestamp", "received_at"))].filter(Boolean).join(", ")} onOpen={id ? () => { setOpen(message); setFile(null); void act("read", async () => { const full = messageIn(await ask("agentmail.read", { messageId: id })); setOpen({ ...message, ...full }); }); } : undefined} />); })}</Rows>)}
      {list?.next && <span><Button size="small" tone="line" busy={busy === "list"} onClick={() => void load(list.next)}>Show more</Button></span>}
      {open && (
        <Dialog wide title={textOf(open, "subject") || "No subject"} onClose={() => setOpen(null)}>
          <span className="n-grey">{textOf(open, "from", "sender", "from_address")}</span>
          {busy === "read" ? <Loading /> : <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{(textOf(open, "text", "extracted_text", "body", "preview", "snippet") || "This message has no plain text.").slice(0, 12_000)}</p>}
          {attachmentsIn(open).length > 0 && <Rows label="Attached">{attachmentsIn(open).map((item, index) => { const id = textOf(item, "attachment_id", "attachmentId", "id"); return <Row key={id || index} title={textOf(item, "filename", "name") || `File ${index + 1}`}><Button size="small" tone="line" busy={busy === id} disabled={!id} onClick={() => void act(id, async () => setFile(normalizeManagedServiceAttachment(await ask("agentmail.attachment", { messageId: idOf(open), attachmentId: id }))))}>Get it</Button></Row>; })}</Rows>}
          {file && <Note>{file.filename}{file.sizeBytes !== null ? `, ${Math.ceil(file.sizeBytes / 1024).toLocaleString()} KB` : ""}. {file.tooLarge ? "It is too big to open here." : file.expired || !file.downloadUrl ? "The link does not work any more. Get it again." : <><a href={file.downloadUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open it</a>{file.textUrl && <>{" "}or <a href={file.textUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">read its text</a></>}{file.expiresAt ? `, until ${moment(file.expiresAt)}` : ""}</>}</Note>}
          <Problem>{error}</Problem>
        </Dialog>)}
    </>
  );
}
