"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { deleteChatUpload, getConnectorMode, getConnectorStatus, listChatUploads, setConnectorMode, type ChatUpload, type SessionCredentials } from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { LetterAvatar } from "../avatar";
import { Icon } from "../icons";
import { Button, Dialog, Empty, Failed, IconButton, Loading, Menu, Note, Row, Rows, Segment, plainError, useFeedback, useLoad, type MenuItem } from "../kit";
import { fileSize } from "../panels/content/files";
import { findMentions, type MentionTarget } from "./mentions";
import { useDictation } from "./voice";
import type { ChatEngine } from "./useChatEngine";

export function Composer({ engine, spaceId, session, projectId, placeholder, mentions, menu = [] }: { engine: ChatEngine; spaceId: string; session: SessionCredentials; projectId?: string | undefined; placeholder: string; mentions: MentionTarget[]; menu?: Array<MenuItem | false> }) {
  const { input, setInput, isLoading, stopping, pendingUploads, inspectedElement, selfHealStatus } = engine;
  const field = React.useRef<HTMLTextAreaElement>(null);
  const files = React.useRef<HTMLInputElement>(null);
  const [caret, setCaret] = React.useState(0);
  const [focused, setFocused] = React.useState(false);
  const [open, setOpen] = React.useState<"files" | "accounts" | null>(null);
  const inputRef = React.useRef(input);
  inputRef.current = input;
  const dictation = useDictation({ spaceId, session, projectId, sessionId: engine.chatSessionId, onNotice: engine.setUploadNotice, onText: (text) => { setInput(`${inputRef.current.trim()}${inputRef.current.trim() ? " " : ""}${text}`); field.current?.focus(); } });

  React.useLayoutEffect(() => { const box = field.current; if (!box) return; box.style.height = "auto"; if (box.scrollHeight) box.style.height = `${Math.min(180, box.scrollHeight)}px`; }, [input]);

  // "@Ma" just before the caret offers the bots whose name starts that way.
  const typed = /(?:^|\s)@([^@\n]{0,40})$/.exec(input.slice(0, caret))?.[1];
  const suggesting = focused && typed !== undefined && !findMentions(`@${typed.trimEnd()}`, mentions).some((hit) => hit.end >= typed.trimEnd().length + 1 && typed.endsWith(" "));
  const offers = suggesting ? mentions.filter((item) => item.name.toLowerCase().startsWith(typed!.toLowerCase())).slice(0, 6) : [];
  const [pick, setPick] = React.useState(0);
  React.useEffect(() => setPick(0), [typed]);
  const insert = (name: string) => {
    const start = caret - (typed?.length ?? 0) - 1;
    const next = `${input.slice(0, start)}@${name} ${input.slice(caret)}`;
    const at = start + name.length + 2;
    setInput(next); setCaret(at);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(at, at); });
  };
  const busy = isLoading || selfHealStatus?.mode === "waiting";
  const canSend = Boolean(input.trim()) || pendingUploads.length > 0 || Boolean(inspectedElement);
  const chips = pendingUploads.length > 0 || engine.uploading || inspectedElement;
  return (
    <>
      {offers.length > 0 && <div className="n-menu" role="listbox" aria-label="Mention a bot" style={{ bottom: "calc(100% + 6px)", insetInlineStart: 0 }}>
        {offers.map((item, index) => <button key={item.name} type="button" role="option" aria-selected={index === pick} style={index === pick ? { background: "var(--soft)" } : undefined} onPointerDown={(event) => event.preventDefault()} onClick={() => insert(item.name)}><LetterAvatar name={item.name} color={item.color.hex} size={22} />{item.name}</button>)}
      </div>}
      {chips && <div className="n-line">
        {pendingUploads.map((upload) => <span key={upload.key} className="n-chip"><Icon name="file" size={14} />{upload.name}<IconButton small icon="close" iconSize={12} label={`Remove ${upload.name}`} onClick={() => engine.setPendingUploads((now) => now.filter((item) => item.key !== upload.key))} /></span>)}
        {engine.uploading && <span className="n-chip">Uploading…</span>}
        {inspectedElement && <span className="n-chip" title={inspectedElement.text || inspectedElement.selector}>Pointing at {inspectedElement.tag}<IconButton small icon="close" iconSize={12} label="Stop pointing" onClick={() => engine.setInspectedElement(null)} /></span>}
      </div>}
      <form className="n-compose" onSubmit={(event) => { event.preventDefault(); if (canSend) engine.submit(); }}>
        <input ref={files} type="file" multiple hidden onChange={(event) => { const chosen = Array.from(event.target.files ?? []); event.target.value = ""; if (chosen.length) void engine.attachFiles(chosen); }} />
        <span className="n-compose-add"><Menu label="Add to your message" icon="plus" align="left" up items={[{ label: "Attach files", icon: "file", onSelect: () => files.current?.click() },
          Boolean(engine.chatSessionId) && { label: "Files from this chat", icon: "folder", onSelect: () => setOpen("files") }, ...menu,
          Boolean(engine.chatSessionId) && engine.ownAccounts && { label: "Accounts for this chat", icon: "plug", onSelect: () => setOpen("accounts") }]} /></span>
        <textarea ref={field} className="msg-input" rows={1} value={input} placeholder={dictation.state === "recording" ? "Listening…" : dictation.state === "writing" ? "Writing it down…" : placeholder} aria-label={placeholder}
          onChange={(event) => { setInput(event.target.value); setCaret(event.target.selectionStart); }} onSelect={(event) => setCaret(event.currentTarget.selectionStart)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onPaste={(event) => { const pasted = Array.from(event.clipboardData.files); if (pasted.length) { event.preventDefault(); void engine.attachFiles(pasted); } }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (offers.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setPick((now) => (now + (event.key === "ArrowDown" ? 1 : offers.length - 1)) % offers.length); return; }
              if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); insert(offers[pick]!.name); return; }
              if (event.key === "Escape") { setFocused(false); return; }
            }
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (canSend) engine.submit(); }
          }} />
        <IconButton icon={dictation.state === "recording" ? "stop" : "mic"} label={dictation.state === "recording" ? "Stop and write it down" : "Speak instead"} aria-pressed={dictation.state === "recording"} disabled={dictation.state === "writing"} onClick={dictation.toggle} />
        {busy && !canSend ? <IconButton dark icon="stop" label="Stop" disabled={stopping} onClick={() => engine.stop()} /> : <button type="submit" className="n-icon dark send-btn" aria-label={busy ? "Send next" : "Send"} title={busy ? "Send next" : "Send"} disabled={!canSend}><Icon name="send" size={17} /></button>}
      </form>
      {open === "files" && engine.chatSessionId && <EarlierFiles engine={engine} spaceId={spaceId} session={session} sessionId={engine.chatSessionId} projectId={projectId} onClose={() => { setOpen(null); field.current?.focus(); }} />}
      {open === "accounts" && engine.chatSessionId && <Accounts spaceId={spaceId} session={session} sessionId={engine.chatSessionId} onClose={() => setOpen(null)} />}
    </>
  );
}

interface InChat { spaceId: string; session: SessionCredentials; sessionId: string; onClose: () => void }
const MOST_FILES = 6;

/** Files already sent in this chat: attach one again, or delete it. */
function EarlierFiles({ engine, spaceId, session, sessionId, projectId, onClose }: InChat & { engine: ChatEngine; projectId?: string | undefined }) {
  const { say } = useFeedback();
  // A deleted file can stay in the server's list with nothing in it.
  const { data, error, reload, setData } = useLoad(async () => (await listChatUploads(spaceId, sessionId, session, projectId)).filter((file) => file.size > 0).sort((a, b) => (b.uploaded ?? "").localeCompare(a.uploaded ?? "")), [spaceId, sessionId, projectId]);
  const [asking, setAsking] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState("");
  const attached = new Set(engine.pendingUploads.map((item) => item.key)), full = attached.size >= MOST_FILES;
  const remove = async (file: ChatUpload) => {
    setBusy(true); setProblem("");
    try {
      await deleteChatUpload(spaceId, sessionId, file.name, session, projectId);
      engine.setPendingUploads((now) => now.filter((item) => item.key !== file.key));
      setData((now) => now?.filter((item) => item.key !== file.key) ?? null);
      say(t("t.fileDeleted", { name: file.name }));
    } catch (cause) { setProblem(plainError(cause, "It was not deleted. Try again.")); } finally { setBusy(false); setAsking(""); }
  };
  return (
    <Dialog title="Files from this chat" onClose={onClose}>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={2} />
        : data.length === 0 ? <Empty title="No files yet">What you attach in this chat shows up here, so you can use it again.</Empty>
          : <Rows>{data.map((file) => asking === file.key
            ? <Row key={file.key} title={`Delete ${file.name}?`} sub="It can't be brought back."><Button size="small" disabled={busy} onClick={() => setAsking("")}>Keep</Button><Button size="small" tone="red" busy={busy} onClick={() => void remove(file)}>Delete</Button></Row>
            : <Row key={file.key} title={file.name} sub={[fileSize(file.size), file.uploaded && relativeTime(file.uploaded)].filter(Boolean).join(", ")}>
              {attached.has(file.key) ? <span className="n-small n-grey">Attached</span> : <Button size="small" tone="line" disabled={full} onClick={() => { engine.setPendingUploads((now) => [...now, file]); onClose(); }}>Attach</Button>}
              <IconButton small icon="trash" label={`Delete ${file.name}`} onClick={() => setAsking(file.key)} />
            </Row>)}</Rows>}
      {full && <p className="n-small n-grey">A message takes up to {MOST_FILES} files.</p>}
      {problem && <Note tone="bad">{problem}</Note>}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

type Mode = "business" | "personal";
const MODES: ReadonlyArray<{ value: Mode; label: string }> = [{ value: "business", label: "The usual" }, { value: "personal", label: "Only mine" }];

/** Which account the bot uses for each app, in this chat only. */
function Accounts({ spaceId, session, sessionId, onClose }: InChat) {
  const { data, error, reload, setData } = useLoad(async () => {
    const [apps, modes] = await Promise.all([getConnectorStatus(spaceId, session), getConnectorMode(spaceId, sessionId, session)]);
    return { apps: apps.filter((app) => app.connected), modes };
  }, [spaceId, sessionId]);
  const [problem, setProblem] = React.useState("");
  const pick = async (id: string, mode: Mode) => {
    const show = (next: Mode) => setData((now) => now && { ...now, modes: { ...now.modes, [id]: next } });
    const before = data?.modes[id] ?? "business";
    if (before === mode) return;
    show(mode); setProblem("");
    try { await setConnectorMode(spaceId, sessionId, id, mode, session); } catch (cause) { show(before); setProblem(plainError(cause, "That did not change. Try again.")); }
  };
  return (
    <Dialog title="Accounts for this chat" onClose={onClose}>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={2} />
        : data.apps.length === 0 ? <Empty title="No apps connected yet">Once an app is connected, you choose here whose account this chat uses.</Empty> : <>
          <p className="n-lead">With Only mine, the bot uses the account you connected yourself. If there is none, it tells you and does nothing.</p>
          <Rows>{data.apps.map((app) => <Row key={app.id} title={app.name}><Segment label={`Account for ${app.name}`} value={data.modes[app.id] ?? "business"} options={MODES} onChange={(mode) => void pick(app.id, mode)} /></Row>)}</Rows>
        </>}
      {problem && <Note tone="bad">{problem}</Note>}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}
