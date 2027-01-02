"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { ApiError } from "@/lib/request";
import { assistantMailApi, changeNightLearning, editSkill, exportSkill, type SkillFile, getAssistantCapabilities, getNightLearning, getSkillsDirectory, importSkill, inheritSkills } from "@/lib/api";
import { Markdown } from "../chat/Markdown";
import { saveText } from "../chat/cards";
import { Button, Dialog, Empty, Failed, Loading, Menu, More, Note, PanelHead, Row, Rows, SearchField, Segment, Switch, TextArea, useFeedback, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { skillName } from "./bots/logic";
import { useAct, type Scope } from "./bots/parts";
import { ImportCheck, Versions } from "./bots/BotFile";
import { analyzeSkill } from "./bots/botFileLogic";
import type { PanelProps } from "./registry";

export default function Skills({ spaceId, session, bot, small }: PanelProps) {
  const projectId = bot && bot.role !== "space" ? bot.id : undefined;
  const { draft } = useSession();
  const { busy, error: failed, act } = useAct();
  const [tab, setTab] = React.useState<"have" | "add">("have");
  const [read, setRead] = React.useState<SkillFile | null>(null);
  const [draftText, setDraftText] = React.useState<string | null>(null);
  const [incoming, setIncoming] = React.useState<string | null>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const can = useLoad(() => getAssistantCapabilities(spaceId, session, projectId), [spaceId, projectId]);
  const caps = can.data;
  if (small) return <><PanelHead title={t("panelsB.skill.title")} />{can.error ? <Failed onRetry={() => void can.reload()}>{can.error}</Failed> : !caps ? <Loading /> : caps.skills.length ? <Rows>{caps.skills.slice(0, 5).map((skill) => <Row key={skill.name} title={skillName(skill.name)} />)}</Rows> : <p className="n-grey" style={{ marginTop: 8 }}>{t("panelsB.skill.noneSmall")}</p>}</>;
  const open = (name: string, save: boolean) => void act(name, async () => { const file = await exportSkill(spaceId, name, session); if (save) saveText(`${name}.SKILL.md`, file.markdown, "text/markdown"); else { setDraftText(null); setRead(file); } });
  const words = (markdown: string) => markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  const write = (file: SkillFile, markdown: string) => act("write", async () => {
    try { await editSkill(spaceId, file.name, markdown, file.version, session); } catch (cause) {
      if (cause instanceof ApiError && cause.errorCode === "file_changed") throw new Error(t("panelsB.doc.skillOld"));
      throw cause;
    }
    setRead(await exportSkill(spaceId, file.name, session)); setDraftText(null);
  }, t("panelsB.doc.saved"));
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.skill.title")}><Segment label={t("panelsB.skill.show")} value={tab} options={[{ value: "have", label: t("panelsB.skill.learned") }, { value: "add", label: t("panelsB.skill.add") }]} onChange={setTab} /></PanelHead>
      <input ref={picker} type="file" accept=".md,text/markdown" hidden aria-label={t("panelsB.skill.file")} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void file.text().then(setIncoming); }} />
      {incoming !== null && <ImportCheck text={analyzeSkill(incoming).text} notices={analyzeSkill(incoming).notices} onClose={() => setIncoming(null)}><Button tone="dark" busy={busy === "file"} onClick={() => void act("file", async () => { await importSkill(spaceId, incoming, session); await can.reload(); setTab("have"); }, t("panelsB.skill.added")).then(() => setIncoming(null))}>{t("panelsB.doc.use")}</Button></ImportCheck>}
      {failed && <Note tone="bad">{failed}</Note>}
      {tab === "add" ? <Directory spaceId={spaceId} session={session} onAdded={can.reload} onFile={() => picker.current?.click()} fileBusy={busy === "file"} /> : can.error ? <Failed onRetry={() => void can.reload()}>{can.error}</Failed> : !caps ? <Loading /> : <>
        {caps.skills.length === 0 ? <Empty title={t("panelsB.skill.emptyTitle")}><span>{t("panelsB.skill.emptyText")}</span><Button tone="line" onClick={() => draft("Learn how to ")}>{t("panelsB.skill.teach")}</Button></Empty>
          : <Rows>{caps.skills.map((skill) => <Row key={skill.name} title={skillName(skill.name)} onOpen={() => open(skill.name, false)}><Menu label={t("panelsB.skill.moreFor", { name: skillName(skill.name) })} items={[{ label: t("panelsB.skill.read"), icon: "file", onSelect: () => open(skill.name, false) }, { label: t("panelsB.skill.download"), icon: "download", onSelect: () => open(skill.name, true) }]} /></Row>)}</Rows>}
        <Overnight spaceId={spaceId} session={session} projectId={projectId} />
        <Shown spaceId={spaceId} session={session} projectId={projectId} />
        {caps.prebuilts.length > 0 && <More title={t("panelsB.skill.builtin", { count: caps.prebuilt_count })}><Rows>{caps.prebuilts.map((item) => <Row key={item.name} title={skillName(item.name)} sub={item.description} />)}</Rows></More>}
      </>}
      {read && <Dialog wide title={skillName(read.name)} onClose={() => setRead(null)}>
        {failed && <Note tone="bad">{failed}</Note>}
        {draftText === null ? <>
          <Markdown text={words(read.markdown)} />
          {read.editable && <Versions versions={read.history.map((old) => ({ id: String(old.version), at: new Date(old.updated_at).toISOString(), text: old.body }))} busy={busy === "write"} onRestore={(text) => void write(read, read.markdown.slice(0, read.markdown.length - words(read.markdown).length) + text)} />}
          <div className="n-dialog-end">{read.editable && <Button tone="line" onClick={() => setDraftText(read.markdown)}>{t("panelsB.doc.edit")}</Button>}<Button onClick={() => open(read.name, true)}>{t("panelsB.skill.download")}</Button><Button tone="dark" onClick={() => setRead(null)}>{t("panelsB.skill.close")}</Button></div>
        </> : <>
          <TextArea rows={14} aria-label={skillName(read.name)} value={draftText} onChange={(event) => setDraftText(event.target.value)} />
          <div className="n-dialog-end"><Button onClick={() => setDraftText(null)}>{t("panelsB.doc.cancel")}</Button><Button tone="dark" busy={busy === "write"} onClick={() => void write(read, draftText)}>{t("panelsB.doc.save")}</Button></div>
        </>}
      </Dialog>}
    </div>
  );
}

function Directory({ spaceId, session, onAdded, onFile, fileBusy }: Scope & { onAdded: () => Promise<void>; onFile: () => void; fileBusy: boolean }) {
  const { busy, error: failed, act } = useAct();
  const [search, setSearch] = React.useState("");
  const { data, error, reload } = useLoad(async () => ({ skills: (await getSkillsDirectory(spaceId, session))?.skills.filter((skill) => !skill.installed) ?? [] }), [spaceId]);
  const needle = search.trim().toLowerCase();
  const shown = (data?.skills ?? []).filter((skill) => !needle || `${skill.name} ${skill.description}`.toLowerCase().includes(needle));
  return (
    <div className="n-stack">
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.skills.length === 0 ? <Empty title={t("panelsB.skill.noMore")}><span>{t("panelsB.skill.noMoreText")}</span></Empty> : <>
        {data.skills.length > 6 && <SearchField value={search} onChange={setSearch} placeholder={t("panelsB.skill.search")} />}
        <Rows>{shown.map((skill) => <Row key={skill.name} title={skillName(skill.name)} sub={skill.description}><Button tone="line" busy={busy === skill.name} onClick={() => void act(skill.name, async () => { await inheritSkills(spaceId, session, [skill.name]); await Promise.all([reload(), onAdded()]); }, t("panelsB.skill.added"))}>{t("panelsB.skill.add")}</Button></Row>)}</Rows>
      </>}
      <span><Button tone="line" icon="upload" busy={fileBusy} onClick={onFile}>{t("panelsB.skill.fromFile")}</Button></span>
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

/** What the bot studied overnight, for this person only. Off until they switch it on. */
function Overnight({ spaceId, session, projectId }: Scope & { projectId?: string | undefined }) {
  const { busy, error: failed, act } = useAct();
  const { data, reload } = useLoad(() => getNightLearning(spaceId, session, projectId), [spaceId, projectId]);
  if (!data?.available) return null;
  const change = (key: string, body: Parameters<typeof changeNightLearning>[2]) => act(key, async () => { await changeNightLearning(spaceId, session, { project_id: projectId, ...body }); await reload(); });
  return (
    <div>
      <Rows label={t("panelsB.skill.night")}>
        <Row title={t("panelsB.skill.nightSwitch")} sub={data.enabled ? data.last_note ?? t("panelsB.skill.nightOn") : t("panelsB.skill.nightOff")}>
          <Switch label={t("panelsB.skill.nightSwitch")} on={data.enabled} disabled={Boolean(busy)} onChange={(enabled) => void change("night", { enabled, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })} />
        </Row>
        {data.tips.map((tip) => (
          <Row key={tip.id} title={tip.tip} sub={tip.note}>
            {tip.status !== "not_kept" && <Button tone="line" busy={busy === tip.id} onClick={() => void change(tip.id, { tip_id: tip.id, on: tip.status !== "on" })}>{tip.status === "on" ? t("panelsB.skill.nightUndo") : t("panelsB.skill.nightUse")}</Button>}
          </Row>))}
      </Rows>
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

const STATUS: Record<string, (() => string) | undefined> = { draft: () => t("panelsB.skill.st.draft"), validated: () => t("panelsB.skill.st.validated"), enabled: () => t("panelsB.skill.st.enabled"), disabled: () => t("panelsB.skill.st.off"), failed: () => t("panelsB.skill.st.failed") };

/** Website steps a person showed the bot. One must pass a test before it can be switched on. */
function Shown({ spaceId, session, projectId }: Scope & { projectId?: string | undefined }) {
  const { confirm } = useFeedback();
  const { draft } = useSession();
  const { busy, error: failed, act } = useAct();
  const [detail, setDetail] = React.useState<{ name: string; text: string } | null>(null);
  const call = <T,>(action: string, args: Record<string, unknown> = {}, write = false) => assistantMailApi<T>(spaceId, session, { action, ...(projectId ? { projectId } : {}), ...args }, write);
  const { data, reload } = useLoad(async () => (await call<{ skills: Array<{ name: string; description: string; status: string }> }>("learning-list")).skills, [spaceId, projectId]);
  if (!data?.length) return null;
  const turn = (name: string, enabled: boolean) => act(name, async () => { await call("learning-enable", { name, confirm: true, enabled }, true); await reload(); }, enabled ? t("panelsB.skill.st.enabled") : t("panelsB.skill.st.off"));
  return (
    <div>
      <Rows label={t("panelsB.skill.shownBy")}>{data.map((skill) => (
        <Row key={skill.name} title={skillName(skill.name)} sub={[skill.description, STATUS[skill.status]?.() ?? skill.status].filter(Boolean).join(" · ")}>
          {["validated", "enabled"].includes(skill.status) ? <Switch label={t("panelsB.skill.use", { name: skillName(skill.name) })} on={skill.status === "enabled"} disabled={Boolean(busy)} onChange={(on) => void turn(skill.name, on)} /> : <Button tone="line" onClick={() => draft(`Test the browser skill "${skill.name}" with a test account and made-up details.`)}>{t("panelsB.skill.test")}</Button>}
          <Menu label={t("panelsB.skill.moreFor", { name: skillName(skill.name) })} items={[
            { label: t("panelsB.skill.steps"), icon: "list", onSelect: () => void act(skill.name, async () => { const { skill: full } = await call<{ skill: unknown }>("learning-read", { name: skill.name }); setDetail({ name: skill.name, text: JSON.stringify(full, null, 2) }); }) },
            { label: t("panelsB.skill.delete"), icon: "trash", bad: true, onSelect: () => confirm({ title: t("panelsB.skill.deleteQ", { name: skillName(skill.name) }), yes: t("panelsB.skill.delete"), red: true, text: t("panelsB.skill.deleteText"), run: async () => { await call("learning-discard", { name: skill.name, confirm: true }, true); await reload(); } }) },
          ]} />
        </Row>))}</Rows>
      {failed && <Note tone="bad">{failed}</Note>}
      {detail && <Dialog wide title={skillName(detail.name)} onClose={() => setDetail(null)}><pre className="n-pre">{detail.text}</pre><div className="n-dialog-end"><Button tone="dark" onClick={() => setDetail(null)}>{t("panelsB.skill.close")}</Button></div></Dialog>}
    </div>
  );
}
