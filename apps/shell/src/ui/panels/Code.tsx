"use client";

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { listConversationGoalActivity, listPullRequestCards, listSubAgents, listWorkspaceFiles, readWorkspaceFile, type GoalActivity, type Project, type WorkspaceFile } from "@/lib/api";
import { parseWorkerMergeResult } from "@/lib/worker-merge-result";
import { ReviewCard } from "../chat/cards";
import { Button, Empty, Failed, Loading, More, Note, PanelHead, Row, Rows, SearchField, Segment, useLoad } from "../kit";
import { useEngine, useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { visibleFiles } from "./bots/logic";
import { FileView, type FileEntry } from "./content/FileView";
import { HelperChanges } from "./machines/Conflict";
import { isCode, plural, when, words } from "./machines/machines";
import { useBotScope, useEvery } from "./machines/shared";
import type { PanelProps } from "./registry";

type Scope = Pick<PanelProps, "spaceId" | "session"> & { bot: Project };

/** Changes that wait for a yes, and the files behind what a bot builds. */
export default function Code({ spaceId, session, bot, small }: PanelProps) {
  const { scoped, picker } = useBotScope(bot);
  const [tab, setTab] = React.useState<"check" | "files">("check");
  return (
    <div className="n-stack">
      <PanelHead title="Code">{!small && <Segment label="Show" value={tab} onChange={setTab} options={[{ value: "check", label: "To check" }, { value: "files", label: "Files" }]} />}</PanelHead>
      {!small && picker}
      {!scoped ? <Loading /> : small || tab === "check" ? <ToCheck key={scoped.id} spaceId={spaceId} session={session} bot={scoped} here={scoped.id === bot?.id} small={small} /> : <Files key={scoped.id} spaceId={spaceId} session={session} bot={scoped} />}
    </div>
  );
}

/** `here`: the bot of this chat. What helpers did is kept per chat, so only that bot's can be shown. */
function ToCheck({ spaceId, session, bot, here, small }: Scope & { here: boolean; small: boolean }) {
  const engine = useEngine();
  const { go } = useShell();
  const { draft } = useSession();
  const chat = here ? engine.chatSessionId : null, agentId = engine.agents.selected || undefined;
  const { data, error, reload } = useLoad(async () => {
    const scope = { sessionId: chat ?? "", ...(agentId ? { agentId } : {}) };
    const [cards, helpers, goals] = await Promise.all([listPullRequestCards(spaceId, bot.id, session), chat ? listSubAgents(spaceId, session, "", scope).catch(() => null) : [], chat ? listConversationGoalActivity(spaceId, session, scope).catch(() => []) : []]);
    return { cards, goals, missed: helpers === null, merges: (helpers ?? []).flatMap((helper) => { const result = helper.result ? parseWorkerMergeResult(helper.result) : null; return result ? [{ helper, result }] : []; }) };
  }, [spaceId, session, bot.id, chat, agentId]);
  useEvery(30_000, () => void reload());
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />;
  const waiting = data.cards.filter((card) => !SETTLED.includes(card.status)), past = data.cards.filter((card) => SETTLED.includes(card.status));
  const open = data.merges.filter(({ result }) => result.workspaceMerge.status === "unapplied" || result.workspaceMerge.status === "partially_resolved"), closed = data.merges.filter((item) => !open.includes(item));
  if (small) return waiting.length + open.length === 0 ? <span className="n-grey">No change waits for you.</span> : (
    <Rows>{waiting.slice(0, 4).map((card) => <Row key={card.id} title={card.title ?? "Changes to check"} sub={plural(card.files?.length ?? 0, "file")} onOpen={() => go(`bots/${bot.id}`)} />)}{open.slice(0, 4).map(({ helper }) => <Row key={helper.id} title={helper.goal} sub="Files to settle" />)}</Rows>);
  const review = (card: (typeof data.cards)[number]) => <ReviewCard key={card.id} spaceId={spaceId} session={session} projectId={bot.id} review={{ id: card.id, status: card.status, card: { ...card } }} />;
  const changes = ({ helper, result }: (typeof data.merges)[number]) => <HelperChanges key={helper.id} spaceId={spaceId} session={session} sessionId={chat ?? ""} agentId={agentId} projectId={bot.id} helper={helper} result={result} onResolved={reload} />;
  return (
    <>
      {data.missed && <Note tone="warn">What helpers changed did not load. It is tried again on its own.</Note>}
      {waiting.map(review)}
      {open.map(changes)}
      {data.goals.flatMap((goal) => goal.decisionChangeCandidates ?? []).map((item, index) => <Note key={index}>Helpers changed different files for the same decision. Look at both before you add them: {item.tasks.map((task) => task.reportedPaths.join(", ")).join(" and ")}.</Note>)}
      {waiting.length + open.length === 0 && <Empty title="Nothing to check"><span>When {bot.name} changes code, you say yes or no here before it goes in.</span><Button tone="line" onClick={() => draft("Change the code so that ")}>Ask for a change</Button></Empty>}
      {past.length + closed.length > 0 && <More title={`Decided (${past.length + closed.length})`}>{past.map(review)}{closed.map(changes)}</More>}
      <Copies goals={data.goals} />
    </>
  );
}
const SETTLED = ["merged", "revisions_requested", "rejected"];

/** Each helper works in its own copy of the files. This is the trail from there to the bot's files. */
function Copies({ goals }: { goals: GoalActivity[] }) {
  const tasks = goals.flatMap((goal) => goal.tasks).flatMap((task) => task.workspaceLineage ? [{ title: task.title, id: task.id, trail: task.workspaceLineage }] : []);
  if (tasks.length === 0) return null;
  return (
    <More title="Where helpers worked"><Rows>{tasks.map(({ id, title, trail }) => (
      <Row key={id} title={title} sub={<>
        {[`Copy ${trail.branch}, try ${trail.attempt}`, trail.base ? `from ${trail.base.parentBranch} version ${trail.base.revision}` : "", trail.lastCheckpoint ? `saved as version ${trail.lastCheckpoint.revision}${trail.lastCheckpoint.savedAt ? ` ${when(trail.lastCheckpoint.savedAt)}` : ""}` : "not saved yet"].filter(Boolean).join(", ")}
        {trail.validationReceipts.map((item, index) => <React.Fragment key={index}><br />Test {words(item.status).toLowerCase()}: {item.sourceBranch} into {item.targetBranch} version {item.targetRevision}, {words(item.publicationStatus).toLowerCase()} ({(item.candidateCommitId ?? item.manifestHash).slice(0, 12)})</React.Fragment>)}
        {trail.publicationAttempts.map((item, index) => <React.Fragment key={`p${index}`}><br />Try {item.attempt} to put it into {item.targetBranch}: {words(item.status).toLowerCase()}</React.Fragment>)}
      </>} />))}</Rows></More>
  );
}

function Files({ spaceId, session, bot }: Scope) {
  const [query, setQuery] = React.useState("");
  const [all, setAll] = React.useState(false);
  const [open, setOpen] = React.useState<FileEntry | null>(null);
  const { data, error, reload } = useLoad(async () => visibleFiles(await listWorkspaceFiles(spaceId, bot.id, session)), [spaceId, session, bot.id]);
  if (open) return <FileView file={open} spaceId={spaceId} session={session} onBack={() => setOpen(null)} onRemoved={() => { setOpen(null); void reload(); }} />;
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />;
  const code = data.filter((file) => isCode(file.path)), list = all ? data : code;
  const shown = list.filter((file) => file.path.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => a.path.localeCompare(b.path));
  const entry = (file: WorkspaceFile): FileEntry => ({ key: file.path, path: file.path, size: file.size, at: file.uploaded, owner: bot.name, botId: bot.id, read: () => readWorkspaceFile(spaceId, bot.id, file.path, session) });
  return (
    <>
      {list.length > 8 && <SearchField value={query} onChange={setQuery} placeholder="Find a file" />}
      {shown.length > 0 ? <Rows>{shown.map((file) => <Row key={file.path} title={file.path} sub={when(file.uploaded)} onOpen={() => setOpen(entry(file))}><span>{Math.max(1, Math.ceil(file.size / 1024)).toLocaleString(dateLocale())} KB</span></Row>)}</Rows>
        : query ? <span className="n-grey">No file with that name.</span> : <Empty title="No code yet"><span>Code {bot.name} writes shows here, with its earlier versions.</span></Empty>}
      {data.length > code.length && <span><Button size="small" onClick={() => setAll((now) => !now)}>{all ? "Only code" : `Show all ${data.length} files`}</Button></span>}
    </>
  );
}
