"use client";

import * as React from "react";
import { assistantMailApi, exportSkill, getAssistantCapabilities, getSkillsDirectory, importSkill, inheritSkills } from "@/lib/api";
import { Markdown } from "../chat/Markdown";
import { saveText } from "../chat/cards";
import { Button, Dialog, Empty, Failed, Loading, Menu, More, Note, PanelHead, Row, Rows, SearchField, Segment, Switch, useFeedback, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { skillName } from "./bots/logic";
import { useAct, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

export default function Skills({ spaceId, session, bot, small }: PanelProps) {
  const projectId = bot && bot.role !== "space" ? bot.id : undefined;
  const { draft } = useSession();
  const { busy, error: failed, act } = useAct();
  const [tab, setTab] = React.useState<"have" | "add">("have");
  const [read, setRead] = React.useState<{ name: string; text: string } | null>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const can = useLoad(() => getAssistantCapabilities(spaceId, session, projectId), [spaceId, projectId]);
  const caps = can.data;
  if (small) return <><PanelHead title="Skills" />{can.error ? <Failed onRetry={() => void can.reload()}>{can.error}</Failed> : !caps ? <Loading /> : caps.skills.length ? <Rows>{caps.skills.slice(0, 5).map((skill) => <Row key={skill.name} title={skillName(skill.name)} />)}</Rows> : <p className="n-grey" style={{ marginTop: 8 }}>No skills learned yet. Bots pick them up as they work.</p>}</>;
  const open = (name: string, save: boolean) => void act(name, async () => { const file = await exportSkill(spaceId, name, session); if (save) saveText(`${name}.SKILL.md`, file.markdown, "text/markdown"); else setRead({ name, text: file.markdown.replace(/^---\n[\s\S]*?\n---\n/, "") }); });
  return (
    <div className="n-stack">
      <PanelHead title="Skills"><Segment label="Show" value={tab} options={[{ value: "have", label: "Learned" }, { value: "add", label: "Add" }]} onChange={setTab} /></PanelHead>
      <input ref={picker} type="file" accept=".md,text/markdown" hidden aria-label="Skill file" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void act("file", async () => { await importSkill(spaceId, await file.text(), session); await can.reload(); setTab("have"); }, "Skill added"); }} />
      {failed && <Note tone="bad">{failed}</Note>}
      {tab === "add" ? <Directory spaceId={spaceId} session={session} onAdded={can.reload} onFile={() => picker.current?.click()} fileBusy={busy === "file"} /> : can.error ? <Failed onRetry={() => void can.reload()}>{can.error}</Failed> : !caps ? <Loading /> : <>
        {caps.skills.length === 0 ? <Empty title="No skills learned yet"><span>When a bot does something well, it keeps the steps as a skill and does it the same way next time.</span><Button tone="line" onClick={() => draft("Learn how to ")}>Teach a skill</Button></Empty>
          : <Rows>{caps.skills.map((skill) => <Row key={skill.name} title={skillName(skill.name)} onOpen={() => open(skill.name, false)}><Menu label={`More for ${skillName(skill.name)}`} items={[{ label: "Read it", icon: "file", onSelect: () => open(skill.name, false) }, { label: "Download", icon: "download", onSelect: () => open(skill.name, true) }]} /></Row>)}</Rows>}
        <Shown spaceId={spaceId} session={session} projectId={projectId} />
        {caps.prebuilts.length > 0 && <More title={`Built-in abilities (${caps.prebuilt_count})`}><Rows>{caps.prebuilts.map((item) => <Row key={item.name} title={skillName(item.name)} sub={item.description} />)}</Rows></More>}
      </>}
      {read && <Dialog wide title={skillName(read.name)} onClose={() => setRead(null)}><Markdown text={read.text} /><div className="n-dialog-end"><Button onClick={() => open(read.name, true)}>Download</Button><Button tone="dark" onClick={() => setRead(null)}>Close</Button></div></Dialog>}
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
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.skills.length === 0 ? <Empty title="No more skills to add"><span>Skills that work well in Spaces like yours show up here.</span></Empty> : <>
        {data.skills.length > 6 && <SearchField value={search} onChange={setSearch} placeholder="Search skills" />}
        <Rows>{shown.map((skill) => <Row key={skill.name} title={skillName(skill.name)} sub={skill.description}><Button tone="line" busy={busy === skill.name} onClick={() => void act(skill.name, async () => { await inheritSkills(spaceId, session, [skill.name]); await Promise.all([reload(), onAdded()]); }, "Skill added")}>Add</Button></Row>)}</Rows>
      </>}
      <span><Button tone="line" icon="upload" busy={fileBusy} onClick={onFile}>Add from a file</Button></span>
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

const STATUS: Record<string, string> = { draft: "Not tried yet", validated: "Tried and works", enabled: "In use", disabled: "Off", failed: "Did not work" };

/** Website steps a person showed the bot. One must pass a test before it can be switched on. */
function Shown({ spaceId, session, projectId }: Scope & { projectId?: string | undefined }) {
  const { confirm } = useFeedback();
  const { draft } = useSession();
  const { busy, error: failed, act } = useAct();
  const [detail, setDetail] = React.useState<{ name: string; text: string } | null>(null);
  const call = <T,>(action: string, args: Record<string, unknown> = {}, write = false) => assistantMailApi<T>(spaceId, session, { action, ...(projectId ? { projectId } : {}), ...args }, write);
  const { data, reload } = useLoad(async () => (await call<{ skills: Array<{ name: string; description: string; status: string }> }>("learning-list")).skills, [spaceId, projectId]);
  if (!data?.length) return null;
  const turn = (name: string, enabled: boolean) => act(name, async () => { await call("learning-enable", { name, confirm: true, enabled }, true); await reload(); }, enabled ? "In use" : "Off");
  return (
    <div>
      <Rows label="Shown by you on a website">{data.map((skill) => (
        <Row key={skill.name} title={skillName(skill.name)} sub={[skill.description, STATUS[skill.status] ?? skill.status].filter(Boolean).join(" · ")}>
          {["validated", "enabled"].includes(skill.status) ? <Switch label={`Use ${skillName(skill.name)}`} on={skill.status === "enabled"} disabled={Boolean(busy)} onChange={(on) => void turn(skill.name, on)} /> : <Button tone="line" onClick={() => draft(`Test the browser skill "${skill.name}" with a test account and made-up details.`)}>Test it</Button>}
          <Menu label={`More for ${skillName(skill.name)}`} items={[
            { label: "See the steps", icon: "list", onSelect: () => void act(skill.name, async () => { const { skill: full } = await call<{ skill: unknown }>("learning-read", { name: skill.name }); setDetail({ name: skill.name, text: JSON.stringify(full, null, 2) }); }) },
            { label: "Delete", icon: "trash", bad: true, onSelect: () => confirm({ title: `Delete ${skillName(skill.name)}?`, yes: "Delete", red: true, text: "To get it back you have to show the steps again.", run: async () => { await call("learning-discard", { name: skill.name, confirm: true }, true); await reload(); } }) },
          ]} />
        </Row>))}</Rows>
      {failed && <Note tone="bad">{failed}</Note>}
      {detail && <Dialog wide title={skillName(detail.name)} onClose={() => setDetail(null)}><pre className="n-pre">{detail.text}</pre><div className="n-dialog-end"><Button tone="dark" onClick={() => setDetail(null)}>Close</Button></div></Dialog>}
    </div>
  );
}
