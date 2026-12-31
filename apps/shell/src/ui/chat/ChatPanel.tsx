"use client";

// The chat side of every session. The engine does the work; this draws it.

import * as React from "react";
import { createPortal } from "react-dom";
import { compactSession, deleteAssistantMemory, getAssistantMemory, getContextUsage, type Message, type SessionCredentials } from "@/lib/api";
import type { MemoryFact } from "@/lib/api/spaces";
import { botColor } from "@/lib/bot-color";
import { useRowWindow } from "@/lib/row-window";
import { splitErrorRef } from "@/lib/user-facing-errors";
import { LetterAvatar } from "../avatar";
import { Bar, Button, IconButton, Note, Ring, TextArea, plainError, useFeedback, useIsPhone, type MenuItem } from "../kit";
import { AppCard, ConnectCard, FileCard, HandoffCard, LimitDialog, OpenReviews, RequestCard, ReviewCard, Sources, UnfinishedCard, composing, requestOf, touchKeyboard, useCopy, type AppCardView } from "./cards";
import { Composer } from "./Composer";
import { ChatFilesContext, UiImage } from "./GenerativeUi";
import { highlightMentions, splitMentionText, type MentionTarget } from "./mentions";
import { authorLabel, liveStepStatus, splitSentPictures } from "./message-helpers";
import { RevealText } from "./RevealText";
import { SavedSteps, Steps } from "./Steps";
import { useVoiceCall } from "./voice";
import type { ChatEngine } from "./useChatEngine";

export interface Speaker { name: string; color?: string | undefined; face: React.ReactNode }

export interface ChatPanelProps {
  engine: ChatEngine;
  spaceId: string;
  session: SessionCredentials;
  /** The bot (or project) this session belongs to. */
  projectId?: string | undefined;
  /** Who answers here. */
  lead: Speaker;
  speakerFor?: ((message: Message) => Speaker | undefined) | undefined;
  personFor?: ((id: string) => string | undefined) | undefined;
  mentions?: MentionTarget[];
  myName: string;
  /** Shown in an empty chat. */
  hello: string;
  placeholder: string;
  /** Several people or bots talk here, so no private-chat extras. */
  shared?: boolean | undefined;
  supportContact?: string | null | undefined;
  onPlan: () => void;
  menu?: Array<MenuItem | false>;
  head?: React.ReactNode;
}

const clock = (at: string) => { const date = new Date(at); return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const NO_MENTIONS: MentionTarget[] = [];

function MessageRow({ id, face, name, time, actions, children }: { id?: string | undefined; face: React.ReactNode; name: string; time?: string | undefined; actions?: React.ReactNode; children: React.ReactNode }) {
  return <div className="n-msg" id={id} tabIndex={-1}>{face}<div className="n-msg-main"><span className="n-msg-name"><strong>{name}</strong>{time && <span className="n-msg-time">{time}</span>}{actions && <span className="n-msg-acts">{actions}</span>}</span>{children}</div></div>;
}

/** What a person wrote. A picture sent from WhatsApp or Telegram arrives as a line of text and shows as the picture. */
function Said({ text, mentions }: { text: string; mentions: MentionTarget[] }) {
  const { words, pictures } = splitSentPictures(text);
  return <>
    {words && <div className="n-said" dir="auto">{splitMentionText(words, mentions).map((part, index) => part.target ? <strong key={index} style={{ color: part.target.color.hex }}>{part.text}</strong> : part.text)}</div>}
    {pictures.map((path) => <UiImage key={path} props={{ path, alt: "Picture sent in the chat" }} />)}
  </>;
}

export function ChatPanel({ engine, spaceId, session, projectId, lead, speakerFor, personFor, mentions = NO_MENTIONS, myName, hello, placeholder, shared, supportContact, onPlan, menu = [], head }: ChatPanelProps) {
  const list = React.useRef<HTMLDivElement>(null);
  const messages = engine.visibleMessages;
  const last = messages[messages.length - 1];
  const rowsWindow = useRowWindow(list, last?.id ?? "");
  const copy = useCopy();
  const call = useVoiceCall({ spaceId, session, projectId, sessionId: engine.chatSessionId });
  const files = React.useMemo(() => ({ spaceId, projectId, session }), [spaceId, projectId, session]);
  const pairs = React.useMemo(() => new Map(engine.delegationItems.flatMap((item) => item.kind === "delegation" ? [[item.request.id, item] as const] : [])), [engine.delegationItems]);
  const swallowed = React.useMemo(() => new Set(engine.delegationItems.flatMap((item) => item.kind === "delegation" && item.reply ? [item.reply.id] : [])), [engine.delegationItems]);

  // Stay at the bottom while new text arrives, unless the person scrolled up to read.
  const follow = React.useRef(true);
  React.useEffect(() => {
    const box = list.current;
    if (!box) return;
    const onScroll = () => { follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; };
    const settle = () => { if (follow.current) box.scrollTop = box.scrollHeight; };
    const watch = new MutationObserver(settle);
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    box.addEventListener("scroll", onScroll, { passive: true });
    // An on-screen keyboard makes the list shorter; the newest message stays in sight.
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(settle);
    resized?.observe(box);
    settle();
    return () => { watch.disconnect(); resized?.disconnect(); box.removeEventListener("scroll", onScroll); };
  }, []);
  React.useEffect(() => { if (last?.role === "user") { follow.current = true; if (list.current) list.current.scrollTop = list.current.scrollHeight; } }, [last?.id, last?.role]);
  React.useEffect(() => highlightMentions(list.current, mentions), [mentions, messages, engine.streamingContent]);

  const announcement = useReplyAnnouncement(engine, [...messages].reverse().find((message) => message.role !== "user")?.id);
  // The message box has its own Enter handler. Keys that must not send are stopped before they reach it.
  const holdEnter = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || !(event.target instanceof HTMLTextAreaElement)) return;
    const picking = event.currentTarget.querySelector('[role="listbox"]');
    if (composing(event) || (touchKeyboard() && !event.shiftKey && !picking)) event.stopPropagation();
  };

  const speaker = (message: Message): Speaker => {
    const found = speakerFor?.(message);
    if (found) return found;
    const name = shared ? authorLabel(message) : null;
    return name ? { name, face: <LetterAvatar name={name} color={botColor(name).hex} size={30} /> } : lead;
  };
  const cardsFor = (message: Message, who: string) => {
    const meta = message.metadata;
    const open = [message.pendingApproval, message.pendingQuestion?.app_tool ? undefined : message.pendingQuestion, ...(message.deferredApprovals ?? [])].filter((item): item is NonNullable<typeof item> => Boolean(item) && !engine.resolvedApprovalIds.has(item!.question_id ?? item!.approval_id));
    const drawn = (meta?.widget_events ?? []).filter((event) => event.version === 1 && event.type === "artifact.created" && typeof event.data.artifact_id === "string" && typeof event.data.filename === "string").map((event) => ({ id: event.data.artifact_id as string, name: event.data.filename as string, type: typeof event.data.content_type === "string" ? event.data.content_type : undefined }));
    const made = [...drawn, ...(meta?.created_artifacts ?? []).filter((item) => !drawn.some((other) => other.id === item.artifact_id)).map((item) => ({ id: item.artifact_id, name: item.filename, type: item.content_type }))];
    const review = meta?.workspace_publication?.review;
    return (
      <>
        {open.map((request) => <RequestCard key={request.question_id ?? request.approval_id} spaceId={spaceId} session={session} request={request} who={who} onDone={(resume) => engine.approvalAnswered(request.question_id ?? request.approval_id, resume, message.id)} />)}
        {meta?.needs_connector && meta.connector_id && <ConnectCard spaceId={spaceId} session={session} id={meta.connector_id} name={meta.connector_name ?? meta.connector_id} onContinue={message.id === last?.id && !engine.isLoading ? () => engine.send(`${meta.connector_name ?? meta.connector_id} is connected now. Please carry on.`) : undefined} />}
        {meta?.consulted_threads?.map((thread) => <HandoffCard key={thread.thread_id} spaceId={spaceId} session={session} title={`${who} asked another bot: ${thread.title}`} sessionId={thread.session_id} />)}
        {projectId && review?.card && <ReviewCard spaceId={spaceId} session={session} projectId={projectId} review={review} />}
        {meta?.widget_deliveries?.map((delivery, index) => <AppCard key={`${delivery.event_id}:${index}`} view={delivery.view as AppCardView} />)}
        {made.map((file) => <FileCard key={file.id} spaceId={spaceId} session={session} artifactId={file.id} name={file.name} type={file.type} />)}
        {projectId && meta?.citations?.length ? <Sources spaceId={spaceId} session={session} projectId={projectId} citations={meta.citations} /> : null}
      </>);
  };

  const rows: React.ReactNode[] = [];
  let lastDay = "";
  const today = new Date().toDateString();
  for (const message of messages) {
    if (swallowed.has(message.id)) continue;
    const day = message.created_at ? new Date(message.created_at).toDateString() : "";
    if (day && day !== lastDay) {
      if (lastDay || day !== today) rows.push(<div key={`day:${day}`} className="n-day">{day === today ? "Today" : new Date(message.created_at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</div>);
      lastDay = day;
    }
    const rowId = `message-point-${message.id}`;
    const pair = pairs.get(message.id);
    if (pair) { rows.push(<div key={message.id} id={rowId}><HandoffCard spaceId={spaceId} session={session} title={`Space bot asked ${lead.name} for you`} request={message} reply={pair.reply} /></div>); continue; }
    if (message.role === "user") {
      const mine = !message.author_id || message.author_id === session.endUserId;
      const name = mine ? myName : personFor?.(message.author_id!) ?? "Member";
      rows.push(
        <MessageRow key={message.id} id={rowId} face={<LetterAvatar name={name} size={30} />} name={name} time={clock(message.created_at)}
          actions={engine.editingId === message.id ? undefined : <><IconButton small icon="copy" label="Copy" onClick={() => copy(message.content)} />{message.id === engine.lastUserMessageId && !engine.isLoading && !shared && <IconButton small icon="edit" label="Edit and send again" onClick={() => { engine.setEditingId(message.id); engine.setEditDraft(message.content); }} />}</>}>
          {engine.editingId === message.id
            ? <><TextArea autoFocus rows={2} value={engine.editDraft} onChange={(event) => engine.setEditDraft(event.target.value)} aria-label="Edit your message" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !composing(event) && !touchKeyboard()) { event.preventDefault(); void engine.submitEdit(message.id); } if (event.key === "Escape") engine.setEditingId(null); }} />
              <span className="n-card-end"><Button size="small" tone="dark" disabled={!engine.editDraft.trim()} onClick={() => void engine.submitEdit(message.id)}>Send</Button><Button size="small" onClick={() => engine.setEditingId(null)}>Cancel</Button></span></>
            : <Said text={message.content} mentions={mentions} />}
        </MessageRow>);
      continue;
    }
    const who = speaker(message);
    rows.push(
      <MessageRow key={message.id} id={rowId} face={who.face} name={who.name} time={clock(message.created_at)} actions={<IconButton small icon="copy" label="Copy" onClick={() => copy(message.content)} />}>
        {message.content ? <div className="n-bubble" dir="auto"><RevealText text={message.content} animate={message.justArrived} revealFrom={message.revealedPrefix} markdown onAction={engine.handleWidgetAction} /></div> : null}
        <SavedSteps steps={message.activity} spaceId={spaceId} sessionId={engine.chatSessionId} runId={message.metadata?.run_id} session={session} />
        {cardsFor(message, who.name)}
      </MessageRow>);
  }
  const shown = rowsWindow.slice(rows);
  const problem = engine.error ? splitErrorRef(engine.error) : null;
  const guarded = engine.error === "destructive_mutation_denied" ? "Blocked for safety. This needs your OK for exactly this item first. Nothing was changed." : engine.error === "egress_dlp_blocked" ? "Blocked for safety. The message held protected details, so nothing was sent." : null;

  const headItems = <>{engine.temporary && <span>Not remembered</span>}{messages[0] && new Date(messages[0].created_at).toDateString() === today && !engine.temporary && <span>Today</span>}
    {head}{engine.chatSessionId && <IconButton small icon="phone" label={call.on ? "End the call" : `Call ${lead.name}`} aria-pressed={call.on} onClick={call.on ? call.end : call.start} />}</>;
  // A phone has no room for a second bar: these sit beside the session's name instead.
  const phone = useIsPhone();
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  React.useEffect(() => setSlot(phone ? document.getElementById("n-chat-head-slot") : null), [phone]);
  return (
    <ChatFilesContext.Provider value={files}>
      <div className="n-panel-body n-chat">
        <div role="status" aria-live="polite" className="n-sr" data-testid="chat-reply-announcer">{announcement}</div>
        {slot ? createPortal(headItems, slot) : <div className="n-chat-head"><strong>Chat</strong>{headItems}</div>}
        {call.on && <div className="n-card" style={{ marginBottom: 12 }}><span className="n-line"><Ring state="running" /><strong>{call.error ? "The call didn't start" : call.status === "idle" ? "Calling…" : call.status === "speaking" ? `${lead.name} is talking` : call.status === "thinking" ? `${lead.name} is thinking` : "Listening"}</strong><Button size="small" tone="line" className="n-push" onClick={call.end}>End</Button></span>
          {call.error ? <span>{call.error}</span> : call.lines.map((line, index) => <span key={index} className="n-small"><strong>{line.role === "user" ? myName : lead.name}</strong> {line.text}</span>)}</div>}
        <div className="n-msgs" ref={list} tabIndex={0} role="log" aria-live="off" aria-label={`Chat with ${lead.name}`}>
          {shown.atStart && engine.hasEarlier && <Button size="small" tone="line" busy={engine.loadingEarlier} onClick={() => void engine.loadEarlier()}>Show earlier messages</Button>}
          {projectId && !shared && <OpenReviews spaceId={spaceId} session={session} projectId={projectId} />}
          {messages.length === 0 && !engine.isLoading && !engine.initializing && <MessageRow face={lead.face} name={lead.name}><div className="n-bubble" dir="auto">{hello}</div></MessageRow>}
          {shown.rows}
          {engine.isLoading && (engine.streamingContent
            ? <MessageRow face={lead.face} name={lead.name}><div className="n-bubble" dir="auto"><RevealText text={engine.streamingContent} animate markdown onAction={engine.handleWidgetAction} /></div>{engine.liveActivity.length > 0 && <Steps steps={engine.liveActivity} live />}</MessageRow>
            : engine.liveActivity.length > 0 ? <MessageRow face={lead.face} name={lead.name}><Steps steps={engine.liveActivity} live /></MessageRow> : null)}
          {engine.isLoading && <span className="n-status" data-testid="chat-live-status"><Ring state={engine.retryStatus || engine.projectQueued ? "waiting" : "running"} />{engine.retryStatus ? `The connection dropped. Trying again (${engine.retryStatus.attempt} of ${engine.retryStatus.max})` : engine.projectQueued ? "Waiting for a turn. Other replies are still running." : `${lead.name} ${liveStepStatus(engine.planSteps.map((step) => step.label))}`}</span>}
          {engine.selfHealStatus && <span className="n-status"><Ring state="waiting" />{engine.selfHealStatus.mode === "fixing" ? `${lead.name} hit a snag and is trying another way (${engine.selfHealStatus.attempt} of ${engine.selfHealStatus.max})` : `${lead.name} tries again as soon as there is room (${engine.selfHealStatus.attempt} of ${engine.selfHealStatus.max})`}</span>}
          {engine.interrupted && engine.chatSessionId && !engine.isLoading && <UnfinishedCard spaceId={spaceId} session={session} sessionId={engine.chatSessionId} run={engine.interrupted} onContinued={engine.onInterruptedContinued} onDismissed={engine.onInterruptedDismissed} />}
          {problem && <Note tone={guarded ? "warn" : "bad"}>{guarded ?? problem.text}{problem.ref && !guarded && <small data-testid="error-ref" className="n-grey" style={{ display: "block" }}>Ref: {problem.ref}</small>}{supportContact && /credit|subscri|quota|402/.test(engine.error!) && <> <a className="n-link" href={supportContact}>Contact support</a></>}</Note>}
          {engine.unattachedApprovals.map((item) => <RequestCard key={item.id} spaceId={spaceId} session={session} request={requestOf(item)} who={lead.name} onDone={(resume) => engine.approvalAnswered(item.id, resume)} />)}
        </div>
        <div className="n-compose-wrap" onKeyDownCapture={holdEnter}>
          {engine.chatSessionId && <ContextStrip spaceId={spaceId} session={session} sessionId={engine.chatSessionId} model={engine.model.selected} turn={engine.messages.length} />}
          {!shared && !engine.temporary && <Remembered spaceId={spaceId} session={session} running={engine.isLoading} />}
          {engine.queued.length > 0 && <span className="n-status">{engine.queued.length === 1 ? "1 message goes" : `${engine.queued.length} messages go`} out when {lead.name} is done.<button type="button" className="n-link" onClick={engine.clearQueued}>Clear</button></span>}
          {engine.unsent.map((entry) => <span key={entry.id} className="n-status" role="status" data-testid="unsent-message"><span dir="auto" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.runDispatched ? "Not confirmed" : "Not sent"}: {entry.text || "your files"}</span><button type="button" className="n-link" disabled={engine.isLoading} onClick={() => engine.retrySend(entry.id)}>Retry</button><button type="button" className="n-link" onClick={() => engine.discardSend(entry.id)}>Discard</button></span>)}
          {engine.uploadNotice && <span className="n-status" role="status"><span>{engine.uploadNotice}</span><button type="button" className="n-link" onClick={() => engine.setUploadNotice(null)}>OK</button></span>}
          {engine.backgroundNotice && <span className="n-status">{engine.backgroundNotice}</span>}
          <Composer engine={engine} spaceId={spaceId} session={session} projectId={projectId} placeholder={placeholder} mentions={mentions}
            menu={[!shared && messages.length === 0 && { label: engine.temporary ? "Remember this chat" : "Don't remember this chat", icon: "memory", onSelect: () => engine.setTemporary(!engine.temporary) }, ...menu]} />
        </div>
        {engine.billingWall && <LimitDialog code={engine.billingWall.code} message={engine.billingWall.message} support={supportContact} onPlan={onPlan} onClose={() => engine.setBillingWall(null)} />}
      </div>
    </ChatFilesContext.Provider>
  );
}

/** Says "Reply ready." when a reply completes: not for one that was stopped, failed or cut off. */
function useReplyAnnouncement(engine: ChatEngine, lastReply: string | undefined): string {
  const [announcement, setAnnouncement] = React.useState("");
  const turn = React.useRef<{ before: string | undefined; stopped: boolean } | null>(null);
  const seen = React.useRef(lastReply);
  React.useEffect(() => {
    if (engine.isLoading) {
      // Cleared at the start of a turn, so the same words are read again at its end.
      if (!turn.current) { turn.current = { before: seen.current, stopped: false }; setAnnouncement(""); }
      if (engine.stopping) turn.current.stopped = true;
      return;
    }
    const run = turn.current;
    turn.current = null;
    seen.current = lastReply;
    if (run && !run.stopped && !engine.error && !engine.interrupted && lastReply !== run.before) setAnnouncement("Reply ready.");
  }, [engine.isLoading, engine.stopping, engine.error, engine.interrupted, lastReply]);
  return announcement;
}

/** Shown only once a long chat fills up. At 85% it is shortened by itself, once per reply. */
function ContextStrip({ spaceId, session, sessionId, model, turn }: { spaceId: string; session: SessionCredentials; sessionId: string; model: string; turn: number }) {
  const { say } = useFeedback();
  const [full, setFull] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const doneFor = React.useRef(-1);
  const read = React.useCallback(() => getContextUsage(spaceId, sessionId, session, model).then((usage) => { setFull(usage.percent_full); return usage; }).catch(() => null), [spaceId, sessionId, session, model]);
  React.useEffect(() => {
    let stale = false;
    void read().then((usage) => {
      if (stale || !usage || usage.transcript_complete !== true || usage.percent_full < 85 || doneFor.current === turn) return;
      doneFor.current = turn;
      void compactSession(spaceId, sessionId, session).catch(() => {});
    });
    return () => { stale = true; };
  }, [read, turn, spaceId, sessionId, session]);
  if (full < 40) return null;
  return <span className="n-status"><span style={{ width: 60 }}><Bar thin value={full} label="How full this chat is" /></span>This chat is {full}% full<button type="button" className="n-link" disabled={busy} onClick={() => { setBusy(true); compactSession(spaceId, sessionId, session).then(read).then(() => say("Shortened. Your messages stay.")).catch((cause) => say(plainError(cause, "It was not shortened. Try again."))).finally(() => setBusy(false)); }}>{busy ? "Shortening…" : "Shorten it"}</button></span>;
}

/** Facts that were not there before the reply. Only ones the person can take back. */
export function newlyRemembered(before: ReadonlySet<string>, after: MemoryFact[]): Array<MemoryFact & { id: string }> {
  return after.filter((fact): fact is MemoryFact & { id: string } => Boolean(fact.id) && fact.deletable !== false && !before.has(fact.id!));
}
/** After a reply, says what the bot kept from it, with Undo. Learning runs behind the reply, so it looks twice. */
function Remembered({ spaceId, session, running }: { spaceId: string; session: SessionCredentials; running: boolean }) {
  const [facts, setFacts] = React.useState<Array<MemoryFact & { id: string }>>([]);
  const [error, setError] = React.useState("");
  const before = React.useRef<Promise<Set<string> | null> | null>(null);
  React.useEffect(() => {
    if (running) { setFacts([]); before.current = getAssistantMemory(spaceId, session).then((all) => new Set(all.flatMap((fact) => fact.id ? [fact.id] : []))).catch(() => null); return; }
    const known = before.current;
    if (!known) return;
    let stale = false;
    const look = async () => { const ids = await known; const all = ids ? await getAssistantMemory(spaceId, session).catch(() => null) : null; if (!stale && ids && all) setFacts(newlyRemembered(ids, all)); };
    const timers = [window.setTimeout(() => void look(), 5_000), window.setTimeout(() => void look(), 20_000)];
    return () => { stale = true; timers.forEach((timer) => window.clearTimeout(timer)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a reply starting or ending is what matters.
  }, [running, spaceId]);
  const undo = (fact: MemoryFact & { id: string }) => deleteAssistantMemory(spaceId, fact.category, fact.id, session).then(() => { before.current = before.current?.then((ids) => ids && new Set([...ids, fact.id])) ?? null; setFacts((now) => now.filter((item) => item.id !== fact.id)); setError(""); }).catch((cause) => setError(plainError(cause)));
  return <>{facts.map((fact) => <span key={fact.id} className="n-status" role="status">Remembered: {fact.key}: {typeof fact.value === "string" ? fact.value : JSON.stringify(fact.value)}<button type="button" className="n-link" onClick={() => void undo(fact)}>Undo</button></span>)}{error && <span className="n-status">{error}</span>}</>;
}
