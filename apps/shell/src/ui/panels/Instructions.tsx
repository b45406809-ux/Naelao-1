"use client";

// Part 35: what a bot is told (INSTRUCTIONS.md) and its notes (PROJECT.md), to read, change, bring in and take away.

import * as React from "react";
import { getBotFileHistory, getBotFiles, getOutsideGroups, INSTRUCTION_ROLES, saveBotFile, setOutsideGroup, type BotFile, type BotFileState, type BotFiles, type InstructionRole } from "@/lib/api";
import { t } from "@/lib/i18n/screens/panels-b";
import { ApiError } from "@/lib/request";
import { Markdown } from "../chat/Markdown";
import { saveText } from "../chat/cards";
import { Button, Dialog, Empty, Failed, Loading, More, Note, PanelHead, Segment, Select, Switch, TextArea, useLoad } from "../kit";
import { ImportCheck, Versions } from "./bots/BotFile";
import { analyzeImport, joinBelow } from "./bots/botFileLogic";
import { useAct, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

type Which = "instructions" | "notes";
type Who = "everyone" | InstructionRole;

const who = (role: Who) => role === "everyone" ? t("panelsB.doc.everyone") : role === "guest" ? t("panelsB.doc.guests") : t(`panelsB.mem.role.${role}`);
const stateOf = (files: BotFiles, id: BotFile): BotFileState => id === "instructions" || id === "notes" ? files[id] : files.roles[id.slice("instructions-".length) as InstructionRole];
const withState = (files: BotFiles, id: BotFile, state: BotFileState): BotFiles => id === "instructions" || id === "notes" ? { ...files, [id]: state } : { ...files, roles: { ...files.roles, [id.slice("instructions-".length)]: state } };

export default function Instructions({ spaceId, session, bot, small }: PanelProps) {
  const [which, setWhich] = React.useState<Which>("instructions");
  const [role, setRole] = React.useState<Who>("everyone");
  const { data, error, reload, setData } = useLoad(async () => bot ? getBotFiles(spaceId, bot.id, session) : null, [spaceId, bot?.id]);
  if (!bot) return <Empty title={t("panelsB.doc.open")} />;
  const id: BotFile = which === "notes" ? "notes" : role === "everyone" ? "instructions" : `instructions-${role}`;
  if (small) return <><PanelHead title={t("panelsB.doc.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : <p className="n-grey n-small" style={{ overflowWrap: "anywhere" }}>{data.instructions.text.slice(0, 200) || t("panelsB.doc.noInstructions")}</p>}</>;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.doc.title")}><Segment label={t("panelsB.doc.show")} value={which} options={[{ value: "instructions", label: t("panelsB.doc.title") }, { value: "notes", label: t("panelsB.doc.notes") }]} onChange={setWhich} /></PanelHead>
      {which === "instructions" && <label className="n-line" style={{ flexWrap: "nowrap" }}><span className="n-small n-grey">{t("panelsB.doc.for")}</span><Select value={role} onChange={(event) => setRole(event.target.value as Who)} style={{ width: "auto", maxWidth: "100%" }}>{(["everyone", ...INSTRUCTION_ROLES] as const).map((one) => <option key={one} value={one}>{who(one)}</option>)}</Select></label>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} /> :
        <File key={`${bot.id}:${id}`} spaceId={spaceId} session={session} botId={bot.id} botName={bot.name} id={id} files={data}
          onSaved={(saved) => setData((before) => { if (!before) return before; const old = stateOf(before, id); return withState(before, id, { ...old, ...saved, versions: Math.min(20, old.versions + (saved.hash === old.hash ? 0 : 1)) }); })} reload={reload} />}
      {id === "instructions-guest" && data && <Groups spaceId={spaceId} session={session} botId={bot.id} ready={Boolean(data.roles.guest.text.trim())} />}
    </div>
  );
}

/** The outside groups that have written to this bot. It answers in one only when switched on here. */
function Groups({ spaceId, session, botId, ready }: Scope & { botId: string; ready: boolean }) {
  const { data, error, reload, setData } = useLoad(() => getOutsideGroups(spaceId, botId, session), [spaceId, botId]);
  const { busy, error: failed, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  return (
    <div className="n-stack">
      <strong>{t("panelsB.doc.groups")}</strong>
      <p className="n-small n-grey" style={{ margin: 0 }}>{t(!data.groups.length ? "panelsB.doc.groups.none" : ready ? "panelsB.doc.groups.b" : "panelsB.doc.groups.write")}</p>
      {failed && <Note tone="bad">{failed}</Note>}
      {data.groups.map((group) => <span key={group.id} className="n-line" style={{ flexWrap: "nowrap", justifyContent: "space-between" }}>
        <span style={{ overflowWrap: "anywhere" }}>{group.name} <span className="n-small n-grey">{group.channel}</span></span>
        <Switch on={group.on} label={group.name} disabled={Boolean(busy) || (!ready && !group.on)} onChange={(on) => void act(group.id, async () => setData(await setOutsideGroup(spaceId, botId, group.id, on, session)))} />
      </span>)}
    </div>
  );
}

function File({ spaceId, session, botId, botName, id, files, onSaved, reload }: Scope & { botId: string; botName: string; id: BotFile; files: BotFiles; onSaved: (saved: { text: string; hash: string }) => void; reload: () => Promise<void> }) {
  const file = stateOf(files, id), text = file.text;
  const which: Which = id === "notes" ? "notes" : "instructions", role = id.startsWith("instructions-") ? id.slice("instructions-".length) : "";
  const { busy, error: failed, act } = useAct();
  // The hash the edit started from, so a change made meanwhile is noticed.
  const [edit, setEdit] = React.useState<{ text: string; base: string } | null>(null);
  const [theirs, setTheirs] = React.useState<{ text: string; hash: string; mine: string } | null>(null);
  const [incoming, setIncoming] = React.useState<ReturnType<typeof analyzeImport> | null>(null);
  const [trimmed, setTrimmed] = React.useState<{ text: string; base: string } | null>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const [history, setHistory] = React.useState<Array<{ id: string; at: string; text: string }> | null>(null);
  const showHistory = () => act("history", async () => setHistory((await getBotFileHistory(spaceId, botId, id, session)).history.map((old) => ({ id: old.id, at: old.replaced_at, text: old.text }))));
  const name = `${botName} ${which === "instructions" ? "AGENTS" : "PROJECT"}${role ? `.${role}` : ""}.md`;

  const save = async (next: string, base: string) => {
    await act("save", async () => {
      if (next.length > file.max) { throw new Error(t("panelsB.doc.tooLong", { max: file.max })); }
      try {
        onSaved(await saveBotFile(spaceId, botId, id, next, base, session));
        setEdit(null); setTheirs(null); setTrimmed(null); setIncoming(null); setHistory(null);
      } catch (cause) {
        const body = cause instanceof ApiError ? cause.body as { current?: { text: string; hash: string }; text?: string } | undefined : undefined;
        if (cause instanceof ApiError && cause.errorCode === "text_trimmed" && body?.text !== undefined) { setTrimmed({ text: body.text, base }); setIncoming(null); return; }
        if (!body?.current) throw cause;
        setTheirs({ ...body.current, mine: next }); setTrimmed(null); setIncoming(null);
      }
    }, t("panelsB.doc.saved"));
  };
  return (
    <div className="n-stack">
      <input ref={picker} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden aria-label={t("panelsB.doc.file")} onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) void chosen.text().then((raw) => setIncoming(analyzeImport(raw))); }} />
      {failed && <Note tone="bad">{failed}</Note>}
      {theirs && <Note tone="warn">
        <strong>{t("panelsB.doc.changed")}</strong>
        <More title={t("panelsB.doc.changed.now")} open><pre className="n-pre" style={{ maxHeight: "30vh" }}>{theirs.text || t("panelsB.doc.empty")}</pre></More>
        <span className="n-line"><Button tone="dark" busy={busy === "save"} onClick={() => void save(theirs.mine, theirs.hash)}>{t("panelsB.doc.mine")}</Button><Button tone="line" onClick={() => { setTheirs(null); setEdit(null); void reload(); }}>{t("panelsB.doc.theirs")}</Button></span>
      </Note>}
      {edit ? <>
        {role === "guest" && <Note tone="warn">{t("panelsB.doc.guestWarn")}</Note>}
        <TextArea autoFocus rows={16} aria-label={t(which === "notes" ? "panelsB.doc.notes" : "panelsB.doc.title")} value={edit.text} onChange={(event) => setEdit({ ...edit, text: event.target.value })} />
        <span className="n-small n-grey">{edit.text.length}/{file.max}</span>
        <span className="n-line"><Button tone="dark" busy={Boolean(busy)} disabled={edit.text.length > file.max} onClick={() => save(edit.text, edit.base)}>{t("panelsB.doc.save")}</Button><Button onClick={() => { setEdit(null); setTheirs(null); }}>{t("panelsB.doc.cancel")}</Button></span>
      </> : <>
        {role === "guest" ? <Note tone="warn">{t("panelsB.doc.guestWarn")}</Note> : which === "instructions" && <p className="n-small n-grey" style={{ margin: 0 }}>{t(role ? "panelsB.doc.roleAdds" : "panelsB.doc.where")}</p>}
        {which === "instructions" && !text ? <Empty title={t("panelsB.doc.noInstructions")}><span>{t("panelsB.doc.noInstructions.b")}</span></Empty> : <Markdown text={text} />}
        <span className="n-line">
          <Button tone="dark" onClick={() => setEdit({ text, base: file.hash })}>{t(which === "instructions" && !text ? "panelsB.doc.write" : "panelsB.doc.edit")}</Button>
          <Button tone="line" icon="upload" onClick={() => picker.current?.click()}>{t("panelsB.doc.import")}</Button>
          {text && <Button tone="line" icon="download" onClick={() => saveText(name, text, "text/markdown")}>{t("panelsB.doc.download")}</Button>}
        </span>
        {history ? <Versions open versions={history} busy={busy === "save"} onRestore={(old) => void save(old, file.hash)} />
          : file.versions > 0 && <span><Button tone="quiet" icon="clock" busy={busy === "history"} onClick={() => void showHistory()}>{t("panelsB.doc.versions")}</Button></span>}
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
        <div className="n-dialog-end"><Button onClick={() => setTrimmed(null)}>{t("panelsB.doc.cancel")}</Button><Button tone="dark" busy={busy === "save"} onClick={() => void save(trimmed.text, trimmed.base)}>{t("panelsB.doc.use")}</Button></div>
      </Dialog>}
    </div>
  );
}
