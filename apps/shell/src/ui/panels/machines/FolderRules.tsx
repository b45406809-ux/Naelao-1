"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createLocalGrant, deleteLocalGrant, listLocalGrants, type LocalGrant, type SessionCredentials } from "@/lib/api";
import { Icon } from "../../icons";
import { Button, Dialog, Failed, Field, IconButton, Input, Loading, Note, Row, Rows, Select, plainError, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useCanManage } from "./shared";

type Kind = LocalGrant["grant_type"];
const KIND: Record<Kind, string> = { read: "Look only", write: "Save files", readwrite: "Look and change", exec: "Run commands" };

/** What bots may read, change or run on a connected computer. Nothing is allowed until it is added. */
export function FolderRules({ spaceId, session, botId, short }: { spaceId: string; session: SessionCredentials; botId?: string | undefined; short?: boolean }) {
  const { say } = useFeedback();
  const { botById } = useShell();
  const canManage = useCanManage();
  const [adding, setAdding] = React.useState(false);
  const { data, error, reload } = useLoad(() => listLocalGrants(spaceId, session, botId ? { projectId: botId } : {}), [spaceId, session, botId]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const remove = async (grant: LocalGrant) => {
    try {
      await deleteLocalGrant(spaceId, grant.id, session);
      await reload();
      say(t("t.notAllowedNow"), () => void createLocalGrant(spaceId, session, { grant_type: grant.grant_type, ...(grant.directory ? { directory: grant.directory } : {}), ...(grant.commands.length ? { commands: grant.commands } : {}), ...(grant.project_id ? { project_id: grant.project_id } : {}) }).then(reload, (cause: unknown) => say(plainError(cause))));
    } catch (cause) { say(plainError(cause)); }
  };
  return (
    <div className="n-stack">
      {data.length === 0 ? <p className="n-grey">Nothing is allowed yet. Add a folder bots may use, or commands they may run.</p>
        : <Rows>{(short ? data.slice(0, 4) : data).map((grant) => (
          <Row key={grant.id} lead={<Icon name={grant.grant_type === "exec" ? "terminal" : "folder"} size={18} />} title={grant.grant_type === "exec" ? grant.commands.join(", ") : grant.directory ?? "Folder"} sub={`${KIND[grant.grant_type]}. ${grant.project_id ? botById(grant.project_id)?.name ?? "One bot" : "All bots"}`}>
            {canManage && !short && <IconButton icon="trash" label={`Stop allowing ${grant.grant_type === "exec" ? grant.commands.join(", ") : grant.directory ?? "this folder"}`} onClick={() => void remove(grant)} />}
          </Row>))}</Rows>}
      {canManage ? <span><Button size="small" tone="line" icon="plus" onClick={() => setAdding(true)}>Allow something</Button></span> : <span className="n-small n-grey">Owners and admins can change this.</span>}
      {adding && <AddRule spaceId={spaceId} session={session} botId={botId} onClose={() => setAdding(false)} onAdded={async () => { setAdding(false); await reload(); say(t("t.allowed")); }} />}
    </div>
  );
}

function AddRule({ spaceId, session, botId, onClose, onAdded }: { spaceId: string; session: SessionCredentials; botId?: string | undefined; onClose: () => void; onAdded: () => Promise<void> }) {
  const { botById } = useShell();
  const [kind, setKind] = React.useState<Kind>("read");
  const [value, setValue] = React.useState("");
  const [everyone, setEveryone] = React.useState(!botId);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const commands = value.split(",").map((item) => item.trim()).filter(Boolean);
  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      await createLocalGrant(spaceId, session, { grant_type: kind, ...(kind === "exec" ? { commands } : { directory: value.trim() }), ...(botId && !everyone ? { project_id: botId } : {}) });
      await onAdded();
    } catch (cause) { setError(plainError(cause)); setBusy(false); }
  };
  return (
    <Dialog title="What may bots do there?" onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => void add(event)}>
        <Field label="Allow"><Select value={kind} onChange={(event) => { setKind(event.target.value as Kind); setValue(""); }}>{(Object.keys(KIND) as Kind[]).map((item) => <option key={item} value={item}>{KIND[item]}</option>)}</Select></Field>
        {kind === "exec" ? <Field label="Commands" hint="Exactly as typed, with commas between them"><Input value={value} placeholder="npm test, git status" onChange={(event) => setValue(event.target.value)} /></Field>
          : <Field label="Folder"><Input value={value} placeholder="/Users/jo/Quotes" onChange={(event) => setValue(event.target.value)} /></Field>}
        {botId && <Field label="For"><Select value={everyone ? "all" : "one"} onChange={(event) => setEveryone(event.target.value === "all")}><option value="one">{botById(botId)?.name ?? "This bot"}</option><option value="all">All bots</option></Select></Field>}
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" type="submit" tone="dark" busy={busy} disabled={kind === "exec" ? !commands.length : !value.trim()}>Allow</Button></div>
      </form>
    </Dialog>
  );
}
