"use client";

// Part 34: what a bot is told (INSTRUCTIONS.md) and its notes (PROJECT.md), to read, change, bring in and take away.

import * as React from "react";
import { getBotFiles, previewBotFile, saveBotFile, type BotFiles } from "@/lib/api";
import { t } from "@/lib/i18n/screens/panels-b";
import { ApiError } from "@/lib/request";
import { Markdown } from "../chat/Markdown";
import { saveText } from "../chat/cards";
import { Button, Dialog, Empty, Failed, Loading, More, Note, PanelHead, Segment, TextArea, useLoad } from "../kit";
import { ImportCheck, Versions } from "./bots/BotFile";
import { analyzeImport, joinBelow } from "./bots/botFileLogic";
import { useAct, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

type Which = "instructions" | "notes";

export default function Instructions({ spaceId, session, bot, small }: PanelProps) {
  const [which, setWhich] = React.useState<Which>("instructions");
  const { data, error, reload, setData } = useLoad(async () => bot ? getBotFiles(spaceId, bot.id, session) : null, [spaceId, bot?.id]);
  if (!bot) return <Empty title={t("panelsB.doc.open")} />;
  const text = data?.[which].text ?? "";
  if (small) return <><PanelHead title={t("panelsB.doc.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <p className="n-grey n-small" style={{ overflowWrap: "anywhere" }}>{data.instructions.text.slice(0, 200) || t("panelsB.doc.noInstructions")}</p>}</>;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.doc.title")}><Segment label={t("panelsB.doc.show")} value={which} options={[{ value: "instructions", label: t("panelsB.doc.title") }, { value: "notes", label: t("panelsB.doc.notes") }]} onChange={setWhich} /></PanelHead>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} /> :
        <File key={`${bot.id}:${which}`} spaceId={spaceId} session={session} botId={bot.id} botName={bot.name} which={which} files={data} text={text}
          onSaved={(saved) => { setData((before) => before ? { ...before, [which]: { ...before[which], ...saved } } : before); void reload(); }} reload={reload} />}
    </div>
  );
}

function File({ spaceId, session, botId, botName, which, files, text, onSaved, reload }: Scope & { botId: string; botName: string; which: Which; files: BotFiles; text: string; onSaved: (saved: { text: string; hash: string }) => void; reload: () => Promise<void> }) {
  const file = files[which];
  const { busy, error: failed, act } = useAct();
  // The hash the edit started from, so a change made meanwhile is noticed.
  const [edit, setEdit] = React.useState<{ text: string; base: string } | null>(null);
  const [theirs, setTheirs] = React.useState<{ text: string; hash: string; mine: string } | null>(null);
  const [incoming, setIncoming] = React.useState<ReturnType<typeof analyzeImport> | null>(null);
  const [trimmed, setTrimmed] = React.useState<{ text: string; base: string } | null>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const name = `${botName} ${which === "instructions" ? "AGENTS" : "PROJECT"}.md`;

  const write = async (next: string, base: string) => {
    let tooLong = false;
    await act("save", async () => {
      if (next.length > file.max) { tooLong = true; throw new Error(t("panelsB.doc.tooLong", { max: file.max })); }
      try {
        onSaved(await saveBotFile(spaceId, botId, which, next, base, session));
        setEdit(null); setTheirs(null); setTrimmed(null); setIncoming(null);
      } catch (cause) {
        const current = cause instanceof ApiError && cause.errorCode === "file_changed" ? (cause.body as { current?: { text: string; hash: string } } | undefined)?.current : undefined;
        if (!current) throw cause;
        setTheirs({ ...current, mine: next }); setTrimmed(null); setIncoming(null);
      }
    }, t("panelsB.doc.saved"));
    return !tooLong;
  };
  // Notes have fixed headings, so show what will be kept before saving anything that would be dropped.
  const save = (next: string, base: string) => {
    if (which !== "notes") return void write(next, base);
    void act("check", async () => {
      const kept = (await previewBotFile(spaceId, botId, which, next, session)).text;
      if (kept.trim() === next.trim()) setTimeout(() => void write(next, base)); else setTrimmed({ text: kept, base });
    });
  };

  return (
    <div className="n-stack">
      <input ref={picker} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden aria-label={t("panelsB.doc.file")} onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) void chosen.text().then((raw) => setIncoming(analyzeImport(raw))); }} />
      {failed && <Note tone="bad">{failed}</Note>}
      {theirs && <Note tone="warn">
        <strong>{t("panelsB.doc.changed")}</strong>
        <More title={t("panelsB.doc.changed.now")} open><pre className="n-pre" style={{ maxHeight: "30vh" }}>{theirs.text || t("panelsB.doc.empty")}</pre></More>
        <span className="n-line"><Button tone="dark" busy={busy === "save"} onClick={() => void write(theirs.mine, theirs.hash)}>{t("panelsB.doc.mine")}</Button><Button tone="line" onClick={() => { setTheirs(null); setEdit(null); void reload(); }}>{t("panelsB.doc.theirs")}</Button></span>
      </Note>}
      {edit ? <>
        <TextArea autoFocus rows={16} aria-label={t(which === "notes" ? "panelsB.doc.notes" : "panelsB.doc.title")} value={edit.text} onChange={(event) => setEdit({ ...edit, text: event.target.value })} />
        <span className="n-small n-grey">{edit.text.length}/{file.max}</span>
        <span className="n-line"><Button tone="dark" busy={Boolean(busy)} disabled={edit.text.length > file.max} onClick={() => save(edit.text, edit.base)}>{t("panelsB.doc.save")}</Button><Button onClick={() => { setEdit(null); setTheirs(null); }}>{t("panelsB.doc.cancel")}</Button></span>
      </> : <>
        {which === "instructions" && !text ? <Empty title={t("panelsB.doc.noInstructions")}><span>{t("panelsB.doc.noInstructions.b")}</span></Empty> : <Markdown text={text} />}
        <span className="n-line">
          <Button tone="dark" onClick={() => setEdit({ text, base: file.hash })}>{t(which === "instructions" && !text ? "panelsB.doc.write" : "panelsB.doc.edit")}</Button>
          <Button tone="line" icon="upload" onClick={() => picker.current?.click()}>{t("panelsB.doc.import")}</Button>
          {text && <Button tone="line" icon="download" onClick={() => saveText(name, text, "text/markdown")}>{t("panelsB.doc.download")}</Button>}
        </span>
        <Versions versions={file.history.map((old) => ({ id: old.id, at: old.replaced_at, text: old.text }))} busy={busy === "save"} onRestore={(old) => void write(old, file.hash)} />
        {which === "instructions" && files.role && <More title={t("panelsB.doc.role")}><Markdown text={files.role} /></More>}
        {which === "notes" && files.log && <More title={t("panelsB.doc.log")}><pre className="n-pre" style={{ maxHeight: "40vh" }}>{files.log}</pre></More>}
      </>}
      {incoming && <ImportCheck text={incoming.text} notices={incoming.notices} onClose={() => setIncoming(null)}>
        {which === "instructions" && text.trim() && <Button tone="line" busy={Boolean(busy)} onClick={() => save(joinBelow(text, incoming.text), file.hash)}>{t("panelsB.doc.addBelow")}</Button>}
        <Button tone="dark" busy={Boolean(busy)} onClick={() => { setIncoming(null); save(incoming.text, file.hash); }}>{t(which === "instructions" && !text.trim() ? "panelsB.doc.use" : "panelsB.doc.replace")}</Button>
      </ImportCheck>}
      {trimmed && <Dialog wide title={t("panelsB.doc.willSave")} onClose={() => setTrimmed(null)}>
        <p className="n-lead">{t("panelsB.doc.willSave.b")}</p>
        <pre className="n-pre" style={{ maxHeight: "40vh" }}>{trimmed.text}</pre>
        <div className="n-dialog-end"><Button onClick={() => setTrimmed(null)}>{t("panelsB.doc.cancel")}</Button><Button tone="dark" busy={busy === "save"} onClick={() => void write(trimmed.text, trimmed.base)}>{t("panelsB.doc.use")}</Button></div>
      </Dialog>}
    </div>
  );
}
