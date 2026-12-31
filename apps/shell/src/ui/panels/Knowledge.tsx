"use client";

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  ApiError, applyWebsiteKnowledgeRefresh, decideLearning, deleteKbDocument, getRestoredKbDocumentContent, listKbDocuments, listLearnings, previewWebsiteKnowledgeSource, reindexRestoredKbDocument, searchKb, setWebsiteKnowledgeRefreshSchedule,
  type KbDocument, type KbSearchResult, type LearningSuggestion, type Project, type WebsiteKnowledgePreview,
} from "@/lib/api";
import { BotTile } from "../avatar";
import { Icon } from "../icons";
import { Button, Dialog, Empty, Failed, Field, Loading, Menu, More, Note, PanelHead, Pill, Row, Rows, SearchField, Segment, TextArea, useFeedback, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { factSentence, shortTime } from "./bots/logic";
import { useAct } from "./bots/parts";
import { AddKnowledge } from "./content/AddKnowledge";
import { Collections } from "./content/Collections";
import { cleanPassage, sourceKind, sourceLine, sourceState, type SourceKind } from "./content/knowledge";
import type { PanelProps } from "./registry";
import { t } from "@/lib/i18n/screens/panels-a";

type Filter = "all" | SourceKind;
const FILTERS = [{ value: "all", label: "panelsA.all" }, { value: "facts", label: "panelsA.know.facts" }, { value: "files", label: "panelsA.files.title" }, { value: "sites", label: "panelsA.know.sites" }] as const;
const NONE = { all: "panelsA.know.emptyTitle", facts: "panelsA.know.noFacts", files: "panelsA.know.noFiles", sites: "panelsA.know.noSites" } as const;
const ICON = { facts: "book", files: "file", sites: "globe" } as const;

export default function Knowledge({ spaceId, session, bot, project, small }: PanelProps) {
  const shell = useShell();
  const { confirm } = useFeedback();
  const { openPanel } = useSession();
  const { busy, error: failed, act } = useAct();
  const own = bot && bot.role !== "space" ? bot : undefined;
  const placeId = project?.id ?? own?.id;
  // The Space's own list leaves out what only one bot knows, so the Space bot asks for each bot too.
  const others = placeId ? [] : shell.bots.slice(0, 30).map((one) => one.id);
  const { data, error, reload } = useLoad(async () => {
    const [main, ...rest] = await Promise.allSettled([listKbDocuments(spaceId, session, placeId), ...others.map((id) => listKbDocuments(spaceId, session, id))]);
    if (main!.status === "rejected") throw main!.reason;
    return [...main!.value, ...rest.flatMap((one) => one.status === "fulfilled" ? one.value : [])].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [spaceId, placeId, others.join()]);
  const lookUp = () => act("ask", async () => {
    const places = [placeId, ...others.filter((id) => data?.some((doc) => doc.project_id === id))];
    const [main, ...rest] = await Promise.allSettled(places.map((id) => searchKb(spaceId, session, query.trim(), id)));
    if (main!.status === "rejected") throw main!.reason;
    const found = [...main!.value, ...rest.flatMap((one) => one.status === "fulfilled" ? one.value : [])];
    setAnswers([...new Map(found.map((one) => [one.chunk_id, one])).values()].sort((a, b) => b.score - a.score).slice(0, 8));
  });
  const [filter, setFilter] = React.useState<Filter>("all");
  const [adding, setAdding] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [answers, setAnswers] = React.useState<KbSearchResult[] | null>(null);
  const [fresh, setFresh] = React.useState<{ doc: KbDocument; preview: WebsiteKnowledgePreview; text: string } | null>(null);

  // A check that failed goes on with the same key, so the server counts its tries.
  const checks = React.useRef(new Map<string, string>());
  // Reading and deleting finish on the server a little later.
  const moving = data?.some((doc) => ["pending", "processing", "deleting"].includes(doc.status)) ?? false;
  React.useEffect(() => { if (!moving) return; const timer = window.setInterval(() => void reload(), 5_000); return () => window.clearInterval(timer); }, [moving, reload]);

  const shown = (data ?? []).filter((doc) => filter === "all" || sourceKind(doc) === filter);
  const whose = (doc: KbDocument) => doc.project_id ? shell.botById(doc.project_id)?.name ?? shell.projects.find((one) => one.id === doc.project_id)?.title ?? t("panelsA.know.oneBot") : t("panelsA.know.everyone");
  const none = project ? t("panelsA.know.noneProject") : own ? t("panelsA.know.none", { name: own.name }) : t("panelsA.know.noneAll");
  if (small) return <><PanelHead title={t("panelsA.know.title")} />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.length === 0 ? <p className="n-grey n-small">{t("panelsA.know.smallNone")}</p>
    : <Rows>{data.slice(0, 4).map((doc) => <Row key={doc.id} lead={<Icon name={ICON[sourceKind(doc)]} />} title={doc.title} sub={sourceState(doc)?.text ?? sourceLine(doc)} onOpen={() => openPanel("knowledge")} />)}</Rows>}</>;

  const checkPage = (doc: KbDocument) => act(doc.id, async () => {
    if (doc.source_next_attempt_at && Date.parse(doc.source_next_attempt_at) > Date.now()) throw new Error(t("panelsA.know.retryAfter", { when: new Date(doc.source_next_attempt_at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" }) }));
    const key = checks.current.get(doc.id) ?? crypto.randomUUID();
    checks.current.set(doc.id, key);
    try {
      const preview = await previewWebsiteKnowledgeSource(spaceId, doc.project_id!, session, { document_id: doc.id, idempotency_key: key, url: doc.source_requested_url ?? doc.source_url! });
      if (!preview.refresh_operation_id || preview.expected_source_revision === undefined) throw new Error(t("panelsA.know.pageChanged"));
      setFresh({ doc, preview, text: preview.content });
    } finally { void reload(); }
  });
  const schedule = (doc: KbDocument, hours: 24 | 168 | null) => act(doc.id, async () => { await setWebsiteKnowledgeRefreshSchedule(spaceId, doc.project_id!, doc.id, session, { enabled: hours !== null, interval_hours: hours ?? (doc.source_refresh_interval_hours === 168 ? 168 : 24) }); await reload(); }, hours ? hours === 24 ? t("panelsA.know.readDaily") : t("panelsA.know.readWeekly") : t("panelsA.know.noLonger"));
  const items = (doc: KbDocument) => {
    const site = doc.source_adapter === "website" && Boolean(doc.project_id) && doc.source_state === "current", on = doc.source_refresh_schedule_enabled === 1;
    return [
      doc.source_url ? { label: t("panelsA.know.openPage"), icon: "external" as const, onSelect: () => { window.open(doc.source_url!, "_blank", "noopener"); } } : null,
      site && ["indexed", "failed"].includes(doc.status) ? { label: t("panelsA.know.checkChanges"), icon: "refresh" as const, onSelect: () => void checkPage(doc) } : null,
      ...(site && doc.source_refresh_schedule_available && !on && doc.status === "indexed" ? ([24, 168] as const).map((hours) => ({ label: hours === 24 ? t("panelsA.know.everyDay") : t("panelsA.know.everyWeek"), icon: "clock" as const, onSelect: () => confirm({ title: hours === 24 ? t("panelsA.know.everyDayQ") : t("panelsA.know.everyWeekQ"), text: t("panelsA.know.autoText"), yes: t("panelsA.know.turnOn"), run: async () => { await schedule(doc, hours); } }) })) : []),
      site && on ? { label: t("panelsA.know.stopChecking"), icon: "pause" as const, onSelect: () => void schedule(doc, null) } : null,
      doc.status === "reindex_required" ? { label: t("panelsA.know.reindex"), icon: "refresh" as const, onSelect: () => confirm({ title: t("panelsA.know.reindexQ"), text: t("panelsA.know.reindexText"), yes: t("panelsA.know.goOn"), run: async () => { try { const old = await getRestoredKbDocumentContent(spaceId, doc.id, session); await reindexRestoredKbDocument(spaceId, doc.id, session, { title: old.title, content: old.content }); } finally { await reload(); } } }) } : null,
      doc.status !== "deleting" ? { label: t("panelsA.delete"), icon: "trash" as const, bad: true, onSelect: () => confirm({ title: t("panelsA.know.deleteQ", { name: doc.title }), text: t("panelsA.know.deleteText"), yes: t("panelsA.delete"), red: true, run: async () => { await deleteKbDocument(spaceId, doc.id, session); await reload(); } }) } : null,
    ];
  };
  const learners = project ? [] : own ? [own] : [...(shell.spaceBot ? [shell.spaceBot] : []), ...shell.bots];

  if (adding) return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.know.addTitle")} />
      <AddKnowledge spaceId={spaceId} session={session} projectId={placeId} bots={shell.bots} onCancel={() => setAdding(false)} onAdded={async () => { setAdding(false); await reload(); }} />
    </div>
  );
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsA.know.title")}>
        <Segment<Filter> label={t("panelsA.show")} value={filter} options={FILTERS.map((item) => ({ value: item.value, label: t(item.label) }))} onChange={setFilter} />
        <Button tone="line" icon="plus" onClick={() => setAdding(true)}>{t("panelsA.add")}</Button>
      </PanelHead>
      {data && data.length > 0 && <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); if (query.trim()) void lookUp(); }}>
        <div style={{ flex: 1, minWidth: 0 }}><SearchField value={query} onChange={(next) => { setQuery(next); if (!next) setAnswers(null); }} placeholder={t("panelsA.know.lookUpPlaceholder")} /></div>
        <Button type="submit" tone="line" busy={busy === "ask"} disabled={!query.trim()}>{t("panelsA.know.lookUp")}</Button>
      </form>}
      {failed && <Note tone="bad">{failed}</Note>}
      {answers && (answers.length === 0 ? <Note>{t("panelsA.know.notFound")}</Note>
        : <Rows label={t("panelsA.know.found")}>{answers.map((one) => <Row key={one.chunk_id} title={data?.find((doc) => doc.id === one.doc_id)?.title ?? t("panelsA.know.source")} sub={cleanPassage(one.content)} />)}</Rows>)}
      <Waiting spaceId={spaceId} session={session} bots={learners} />
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} />
        : data.length === 0 ? <Empty title={t("panelsA.know.emptyTitle")}><span>{none}</span><Button tone="dark" onClick={() => setAdding(true)}>{t("panelsA.know.addFirst")}</Button></Empty>
          : shown.length === 0 ? <Empty title={t(NONE[filter])} />
            : <Rows>{shown.map((doc) => { const state = sourceState(doc); return (
              <Row key={doc.id} lead={<Icon name={ICON[sourceKind(doc)]} />} title={doc.title} sub={sourceLine(doc)}>
                {state && <Pill tone={state.tone}>{state.text}</Pill>}
                {!placeId && <span className="n-grey n-small">{whose(doc)}</span>}
                <Menu label={t("panelsA.moreFor", { name: doc.title })} items={items(doc)} />
              </Row>); })}</Rows>}
      {own && data && <More title={t("panelsA.know.share")}><Collections key={own.id} spaceId={spaceId} session={session} projectId={own.id} documents={data} /></More>}
      {fresh && <Dialog wide title={t("panelsA.know.updateQ", { name: fresh.doc.title })} onClose={() => setFresh(null)}>
        <p className="n-lead">{t("panelsA.know.updateText")}</p>
        <Field label={t("panelsA.know.text")}><TextArea rows={10} value={fresh.text} onChange={(event) => setFresh({ ...fresh, text: event.target.value })} /></Field>
        {fresh.preview.warnings.length > 0 && <Note tone="warn">{fresh.preview.warnings.join(" ")}</Note>}
        {failed && <Note tone="bad">{failed}</Note>}
        <div className="n-dialog-end"><Button onClick={() => setFresh(null)}>{t("panelsA.notNow")}</Button><Button tone="dark" busy={busy === "update"} disabled={!fresh.text.trim()} onClick={() => void act("update", async () => {
          const { doc, preview, text } = fresh;
          await applyWebsiteKnowledgeRefresh(spaceId, doc.id, doc.project_id!, session, { title: doc.title, content: text, requested_url: preview.requested_url, final_url: preview.final_url, preview_sha256: preview.preview_sha256, preview_token: preview.preview_token, refresh_operation_id: preview.refresh_operation_id!, expected_source_revision: preview.expected_source_revision! });
          checks.current.delete(doc.id); setFresh(null); await reload();
        }, t("panelsA.know.updated"))}>{t("panelsA.know.update")}</Button></div>
      </Dialog>}
    </div>
  );
}

/** Things other people taught a bot. Nothing is kept for everyone until its owner or an admin says yes. */
function Waiting({ spaceId, session, bots }: Pick<PanelProps, "spaceId" | "session"> & { bots: Project[] }) {
  const { busy, error, act } = useAct();
  const { data, reload } = useLoad(async () => {
    const lists = await Promise.all(bots.slice(0, 30).map(async (bot) => {
      try { return (await listLearnings(spaceId, bot.id, session)).map((row) => ({ bot, row })); }
      catch (cause) { if (cause instanceof ApiError && cause.status === 403) return []; throw cause; }
    }));
    return lists.flat().sort((a, b) => b.row.created_at.localeCompare(a.row.created_at));
  }, [spaceId, bots.map((bot) => bot.id).join()]);
  if (!data?.length) return null;
  const decide = (bot: Project, row: LearningSuggestion, answer: "approve" | "reject") => void act(`${row.id}:${answer}`, async () => { try { await decideLearning(spaceId, bot.id, row.id, answer, session); } finally { await reload(); } }, answer === "approve" ? t("panelsA.know.keptOk") : t("panelsA.notKept"));
  return (
    <div>
      <Rows label={t("panelsA.waitingOk")}>{data.map(({ bot, row }) => (
        <Row key={row.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} space={bot.role === "space"} size={28} />} title={factSentence(row)} sub={t("panelsA.know.taught", { name: bot.role === "space" ? t("panelsA.spaceBot") : bot.name, when: shortTime(row.created_at) })}>
          <Button busy={busy === `${row.id}:reject`} onClick={() => decide(bot, row, "reject")}>{t("panelsA.no")}</Button><Button tone="line" busy={busy === `${row.id}:approve`} onClick={() => decide(bot, row, "approve")}>{t("panelsA.keep")}</Button>
        </Row>))}</Rows>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}
