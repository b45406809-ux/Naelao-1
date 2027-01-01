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
import { isCode, when, words } from "./machines/machines";
import { useBotScope, useEvery } from "./machines/shared";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

type Scope = Pick<PanelProps, "spaceId" | "session"> & { bot: Project };

/** Changes that wait for a yes, and the files behind what a bot builds. */
export default function Code({ spaceId, session, bot, small }: PanelProps) {
  const { scoped, picker } = useBotScope(bot);
  const [tab, setTab] = React.useState<"check" | "files">("check");
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.code.title")}>{!small && <Segment label={t("panelsA.show")} value={tab} onChange={setTab} options={[{ value: "check", label: t("panelsA.code.toCheck") }, { value: "files", label: t("panelsA.files.title") }]} />}</PanelHead>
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
  if (small) return waiting.length + open.length === 0 ? <span className="n-grey">{t("panelsA.code.noneWaits")}</span> : (
    <Rows>{waiting.slice(0, 4).map((card) => <Row key={card.id} title={card.title ?? t("panelsA.code.changes")} sub={t("panelsA.code.fileCount", { count: card.files?.length ?? 0, shown: (card.files?.length ?? 0).toLocaleString(dateLocale()) })} onOpen={() => go(`bots/${bot.id}`)} />)}{open.slice(0, 4).map(({ helper }) => <Row key={helper.id} title={helper.goal} sub={t("panelsA.code.settle")} />)}</Rows>);
  const review = (card: (typeof data.cards)[number]) => <ReviewCard key={card.id} spaceId={spaceId} session={session} projectId={bot.id} review={{ id: card.id, status: card.status, card: { ...card } }} />;
  const changes = ({ helper, result }: (typeof data.merges)[number]) => <HelperChanges key={helper.id} spaceId={spaceId} session={session} sessionId={chat ?? ""} agentId={agentId} projectId={bot.id} helper={helper} result={result} onResolved={reload} />;
  return (
    <>
      {data.missed && <Note tone="warn">{t("panelsA.code.missed")}</Note>}
      {waiting.map(review)}
      {open.map(changes)}
      {data.goals.flatMap((goal) => goal.decisionChangeCandidates ?? []).map((item, index) => <Note key={index}>{t("panelsA.code.decisionClash", { paths: item.tasks.map((task) => task.reportedPaths.join(", ")).join(t("panelsA.and")) })}</Note>)}
      {waiting.length + open.length === 0 && <Empty title={t("panelsA.code.nothingTitle")}><span>{t("panelsA.code.nothing", { name: bot.name })}</span><Button tone="line" onClick={() => draft("Change the code so that ")}>{t("panelsA.code.ask")}</Button></Empty>}
      {past.length + closed.length > 0 && <More title={t("panelsA.code.decided", { count: past.length + closed.length })}>{past.map(review)}{closed.map(changes)}</More>}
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
    <More title={t("panelsA.code.worked")}><Rows>{tasks.map(({ id, title, trail }) => (
      <Row key={id} title={title} sub={<>
        {[t("panelsA.code.copy", { branch: trail.branch, attempt: trail.attempt }), trail.base ? t("panelsA.code.from", { branch: trail.base.parentBranch, revision: trail.base.revision }) : "", trail.lastCheckpoint ? trail.lastCheckpoint.savedAt ? t("panelsA.code.savedAsAt", { revision: trail.lastCheckpoint.revision, when: when(trail.lastCheckpoint.savedAt) }) : t("panelsA.code.savedAs", { revision: trail.lastCheckpoint.revision }) : t("panelsA.code.notSaved")].filter(Boolean).join(", ")}
        {trail.validationReceipts.map((item, index) => <React.Fragment key={index}><br />{t("panelsA.code.test", { status: words(item.status).toLowerCase(), source: item.sourceBranch, target: item.targetBranch, revision: item.targetRevision, publication: words(item.publicationStatus).toLowerCase(), hash: (item.candidateCommitId ?? item.manifestHash).slice(0, 12) })}</React.Fragment>)}
        {trail.publicationAttempts.map((item, index) => <React.Fragment key={`p${index}`}><br />{t("panelsA.code.try", { attempt: item.attempt, target: item.targetBranch, status: words(item.status).toLowerCase() })}</React.Fragment>)}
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
      {list.length > 8 && <SearchField value={query} onChange={setQuery} placeholder={t("panelsA.findFile")} />}
      {shown.length > 0 ? <Rows>{shown.map((file) => <Row key={file.path} title={file.path} sub={when(file.uploaded)} onOpen={() => setOpen(entry(file))}><span>{Math.max(1, Math.ceil(file.size / 1024)).toLocaleString(dateLocale())} KB</span></Row>)}</Rows>
        : query ? <span className="n-grey">{t("panelsA.code.noName")}</span> : <Empty title={t("panelsA.code.noCode")}><span>{t("panelsA.code.noCodeText", { name: bot.name })}</span></Empty>}
      {data.length > code.length && <span><Button size="small" onClick={() => setAll((now) => !now)}>{all ? t("panelsA.code.onlyCode") : t("panelsA.code.showAll", { count: data.length })}</Button></span>}
    </>
  );
}
