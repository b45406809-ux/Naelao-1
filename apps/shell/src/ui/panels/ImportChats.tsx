"use client";

import * as React from "react";
import { decideImportedMemory, listImportedMemories, sendImport, type ImportOutcome, type ImportedMemorySuggestion } from "@/lib/api/import";
import { readExport, type ParsedExport } from "@/lib/import/parse";
import { Button, Empty, Failed, Loading, More, Note, Row, Rows, plainError, useLoad } from "../kit";
import { useAct, type Scope } from "./bots/parts";
import { t } from "@/lib/i18n/screens/panels-a";

const PAGE = 30;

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
    catch (cause) { setState({ error: cause instanceof Error ? cause.message : t("panelsA.import.unreadable") }); }
  };
  const start = async () => {
    if (!file) return;
    setState({ progress: t("panelsA.import.importing") });
    try {
      const done = await sendImport(spaceId, session, file, (at, total) => setState({ progress: t("panelsA.import.progress", { at, total }) }));
      setFile(null); setState({ done }); await memories.reload();
    } catch (cause) { setState({ error: t("panelsA.import.failed", { error: plainError(cause) }) }); }
  };
  return (
    <div className="n-stack">
      <More title={t("panelsA.import.howTitle")}>
        <Note>{t("panelsA.import.how")}</Note>
      </More>
      <input type="file" accept=".zip,.json,application/zip,application/json" aria-label={t("panelsA.import.fileLabel")} disabled={Boolean(state.progress && !state.done)} onChange={(event) => void choose(event.target.files?.[0])} />
      {state.reading && <Loading rows={1} />}
      {file && <span className="n-line">
        <span>{t("panelsA.import.chats", { count: file.conversations.length })}{file.memories.length ? `, ${t("panelsA.import.toReview", { count: file.memories.length })}` : ""}</span>
        <Button tone="dark" busy={Boolean(state.progress)} onClick={() => void start()}>{t("panelsA.import.import")}</Button>
      </span>}
      {state.progress && <Note role="status">{state.progress}</Note>}
      {state.done && <Note tone={state.done.skipped ? "warn" : "good"} role="status">
        {state.done.messages_added ? t("panelsA.import.added", { messages: t("panelsA.import.addedMessages", { count: state.done.messages_added }), chats: t("panelsA.import.newChats", { count: state.done.created }) }) : t("panelsA.import.noNew")}
        {state.done.skipped ? ` ${t("panelsA.import.skipped", { count: state.done.skipped })}` : ""}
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
  if (!waiting.length) return <Empty title={t("panelsA.import.noneTitle")}><span>{t("panelsA.import.none")}</span></Empty>;
  const decide = (id: string, answer: "approve" | "reject") => void act(`${id}:${answer}`, async () => { try { await decideImportedMemory(spaceId, id, answer, session); } finally { await reload(); } }, answer === "approve" ? t("panelsA.import.kept") : t("panelsA.notKept"));
  return (
    <div className="n-stack">
      <Rows label={t("panelsA.waitingOk")}>{waiting.slice(0, drawn).map((item) => <Row key={item.id} title={item.content} sub={[item.source === "claude" ? "Claude" : "ChatGPT", item.label].filter(Boolean).join(", ")}>
        <Button busy={busy === `${item.id}:reject`} onClick={() => decide(item.id, "reject")}>{t("panelsA.no")}</Button><Button tone="line" busy={busy === `${item.id}:approve`} onClick={() => decide(item.id, "approve")}>{t("panelsA.keep")}</Button>
      </Row>)}</Rows>
      {waiting.length > drawn && <span><Button tone="line" onClick={() => setDrawn(drawn + PAGE)}>{t("panelsA.showMore")}</Button></span>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}
