"use client";

import * as React from "react";
import { decideImportedMemory, listImportedMemories, sendImport, type ImportOutcome, type ImportedMemorySuggestion } from "@/lib/api/import";
import { readExport, type ParsedExport } from "@/lib/import/parse";
import { Button, Empty, Failed, Loading, More, Note, Row, Rows, plainError, useLoad } from "../kit";
import { useAct, type Scope } from "./bots/parts";

const PAGE = 30;
const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Bring chats and memory over from ChatGPT or Claude. Chats become your own private chats; memory waits for your yes. */
export default function ImportChats({ spaceId, session }: Scope) {
  const [file, setFile] = React.useState<ParsedExport | null>(null);
  const [state, setState] = React.useState<{ reading?: boolean; progress?: string; done?: ImportOutcome; error?: string }>({});
  const memories = useLoad(() => listImportedMemories(spaceId, session), [spaceId]);
  const choose = async (picked: File | undefined) => {
    setFile(null);
    if (!picked) return setState({});
    setState({ reading: true });
    try { setFile(await readExport(picked, picked.name)); setState({}); }
    catch (cause) { setState({ error: cause instanceof Error ? cause.message : "That file could not be read." }); }
  };
  const start = async () => {
    if (!file) return;
    setState({ progress: "Importing" });
    try {
      const done = await sendImport(spaceId, session, file, (at, total) => setState({ progress: `Importing, ${at} of ${total}` }));
      setFile(null); setState({ done }); await memories.reload();
    } catch (cause) { setState({ error: `${plainError(cause)} Importing the same file again continues where it stopped.` }); }
  };
  return (
    <div className="n-stack">
      <More title="How to get your export">
        <Note>ChatGPT: Settings, Data controls, Export data. Claude: Settings, Privacy, Export data. Choose the zip you get by email. It is read on this device; only chat text and memory are sent.</Note>
      </More>
      <input type="file" accept=".zip,.json,application/zip,application/json" aria-label="Export file from ChatGPT or Claude" disabled={Boolean(state.progress && !state.done)} onChange={(event) => void choose(event.target.files?.[0])} />
      {state.reading && <Loading rows={1} />}
      {file && <span className="n-line">
        <span>{many(file.conversations.length, "chat")}{file.memories.length ? `, ${many(file.memories.length, "thing")} to review` : ""}</span>
        <Button tone="dark" busy={Boolean(state.progress)} onClick={() => void start()}>Import</Button>
      </span>}
      {state.progress && <Note role="status">{state.progress}</Note>}
      {state.done && <Note tone={state.done.skipped ? "warn" : "good"} role="status">
        {state.done.messages_added ? `Added ${many(state.done.messages_added, "message")} and ${many(state.done.created, "new chat")}.` : "No new messages."}
        {state.done.skipped ? ` ${many(state.done.skipped, "chat")} did not fit.` : ""}
      </Note>}
      {state.error && <Note tone="bad">{state.error}</Note>}
      {memories.error ? <Failed onRetry={() => void memories.reload()}>{memories.error}</Failed>
        : memories.data ? <Review spaceId={spaceId} session={session} waiting={memories.data} reload={memories.reload} /> : <Loading rows={1} />}
    </div>
  );
}

function Review({ spaceId, session, waiting, reload }: Scope & { waiting: ImportedMemorySuggestion[]; reload: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [drawn, setDrawn] = React.useState(PAGE);
  if (!waiting.length) return <Empty title="No imported memory to review"><span>Nothing is remembered until you keep it here.</span></Empty>;
  const decide = (id: string, answer: "approve" | "reject") => void act(`${id}:${answer}`, async () => { try { await decideImportedMemory(spaceId, id, answer, session); } finally { await reload(); } }, answer === "approve" ? "Kept, for your chats only" : "Not kept");
  return (
    <div className="n-stack">
      <Rows label="Waiting for your OK">{waiting.slice(0, drawn).map((item) => <Row key={item.id} title={item.content} sub={[item.source === "claude" ? "Claude" : "ChatGPT", item.label].filter(Boolean).join(", ")}>
        <Button busy={busy === `${item.id}:reject`} onClick={() => decide(item.id, "reject")}>No</Button><Button tone="line" busy={busy === `${item.id}:approve`} onClick={() => decide(item.id, "approve")}>Keep</Button>
      </Row>)}</Rows>
      {waiting.length > drawn && <span><Button tone="line" onClick={() => setDrawn(drawn + PAGE)}>Show more</Button></span>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}
