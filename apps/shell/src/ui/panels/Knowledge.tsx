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

type Filter = "all" | SourceKind;
const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [{ value: "all", label: "All" }, { value: "facts", label: "Facts" }, { value: "files", label: "Files" }, { value: "sites", label: "Sites" }];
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
  const whose = (doc: KbDocument) => doc.project_id ? shell.botById(doc.project_id)?.name ?? shell.projects.find((one) => one.id === doc.project_id)?.title ?? "One bot" : "Everyone";
  const none = project ? "Add what the bots in this project should know, like the brief or a price list." : `Add what ${own?.name ?? "your bots"} should know, like prices, rules or a web page. It can be looked up in every chat.`;
  if (small) return <><PanelHead title="Knowledge" />{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.length === 0 ? <p className="n-grey n-small">What bots can look up shows up here.</p>
    : <Rows>{data.slice(0, 4).map((doc) => <Row key={doc.id} lead={<Icon name={ICON[sourceKind(doc)]} />} title={doc.title} sub={sourceState(doc)?.text ?? sourceLine(doc)} onOpen={() => openPanel("knowledge")} />)}</Rows>}</>;

  const checkPage = (doc: KbDocument) => act(doc.id, async () => {
    if (doc.source_next_attempt_at && Date.parse(doc.source_next_attempt_at) > Date.now()) throw new Error(`The last check failed. It can be checked again after ${new Date(doc.source_next_attempt_at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })}.`);
    const key = checks.current.get(doc.id) ?? crypto.randomUUID();
    checks.current.set(doc.id, key);
    try {
      const preview = await previewWebsiteKnowledgeSource(spaceId, doc.project_id!, session, { document_id: doc.id, idempotency_key: key, url: doc.source_requested_url ?? doc.source_url! });
      if (!preview.refresh_operation_id || preview.expected_source_revision === undefined) throw new Error("The page changed while it was being read. Try again.");
      setFresh({ doc, preview, text: preview.content });
    } finally { void reload(); }
  });
  const schedule = (doc: KbDocument, hours: 24 | 168 | null) => act(doc.id, async () => { await setWebsiteKnowledgeRefreshSchedule(spaceId, doc.project_id!, doc.id, session, { enabled: hours !== null, interval_hours: hours ?? (doc.source_refresh_interval_hours === 168 ? 168 : 24) }); await reload(); }, hours ? `It is now read every ${hours === 24 ? "day" : "week"}` : "It is no longer checked");
  const items = (doc: KbDocument) => {
    const site = doc.source_adapter === "website" && Boolean(doc.project_id) && doc.source_state === "current", on = doc.source_refresh_schedule_enabled === 1;
    return [
      doc.source_url ? { label: "Open the page", icon: "external" as const, onSelect: () => { window.open(doc.source_url!, "_blank", "noopener"); } } : null,
      site && ["indexed", "failed"].includes(doc.status) ? { label: "Check for changes", icon: "refresh" as const, onSelect: () => void checkPage(doc) } : null,
      ...(site && doc.source_refresh_schedule_available && !on && doc.status === "indexed" ? ([24, 168] as const).map((hours) => ({ label: hours === 24 ? "Read it every day" : "Read it every week", icon: "clock" as const, onSelect: () => confirm({ title: `Read this page every ${hours === 24 ? "day" : "week"}?`, text: "When the page changes, the new text is used right away, without asking you. This can use some of your credits.", yes: "Turn on", run: async () => { await schedule(doc, hours); } }) })) : []),
      site && on ? { label: "Stop checking it", icon: "pause" as const, onSelect: () => void schedule(doc, null) } : null,
      doc.status === "reindex_required" ? { label: "Make it searchable again", icon: "refresh" as const, onSelect: () => confirm({ title: "Make this searchable again?", text: "Its text is read again from your backup. This can use some of your credits.", yes: "Go on", run: async () => { try { const old = await getRestoredKbDocumentContent(spaceId, doc.id, session); await reindexRestoredKbDocument(spaceId, doc.id, session, { title: old.title, content: old.content }); } finally { await reload(); } } }) } : null,
      doc.status !== "deleting" ? { label: "Delete", icon: "trash" as const, bad: true, onSelect: () => confirm({ title: `Delete ${doc.title}?`, text: "Bots can no longer look it up. It cannot be brought back.", yes: "Delete", red: true, run: async () => { await deleteKbDocument(spaceId, doc.id, session); await reload(); } }) } : null,
    ];
  };
  const learners = project ? [] : own ? [own] : [...(shell.spaceBot ? [shell.spaceBot] : []), ...shell.bots];

  if (adding) return (
    <div className="n-stack">
      <PanelHead title="Add knowledge" />
      <AddKnowledge spaceId={spaceId} session={session} projectId={placeId} bots={shell.bots} onCancel={() => setAdding(false)} onAdded={async () => { setAdding(false); await reload(); }} />
    </div>
  );
  return (
    <div className="n-stack">
      <PanelHead title="Knowledge">
        <Segment label="Show" value={filter} options={FILTERS} onChange={setFilter} />
        <Button tone="line" icon="plus" onClick={() => setAdding(true)}>Add</Button>
      </PanelHead>
      {data && data.length > 0 && <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); if (query.trim()) void lookUp(); }}>
        <div style={{ flex: 1, minWidth: 0 }}><SearchField value={query} onChange={(next) => { setQuery(next); if (!next) setAnswers(null); }} placeholder="Look something up" /></div>
        <Button type="submit" tone="line" busy={busy === "ask"} disabled={!query.trim()}>Look up</Button>
      </form>}
      {failed && <Note tone="bad">{failed}</Note>}
      {answers && (answers.length === 0 ? <Note>Nothing found. Try other words. New sources take a minute to be read.</Note>
        : <Rows label="Found">{answers.map((one) => <Row key={one.chunk_id} title={data?.find((doc) => doc.id === one.doc_id)?.title ?? "A source"} sub={cleanPassage(one.content)} />)}</Rows>)}
      <Waiting spaceId={spaceId} session={session} bots={learners} />
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} />
        : data.length === 0 ? <Empty title="Nothing here yet"><span>{none}</span><Button tone="dark" onClick={() => setAdding(true)}>Add the first one</Button></Empty>
          : shown.length === 0 ? <Empty title={`No ${filter} yet`} />
            : <Rows>{shown.map((doc) => { const state = sourceState(doc); return (
              <Row key={doc.id} lead={<Icon name={ICON[sourceKind(doc)]} />} title={doc.title} sub={sourceLine(doc)}>
                {state && <Pill tone={state.tone}>{state.text}</Pill>}
                {!placeId && <span className="n-grey n-small">{whose(doc)}</span>}
                <Menu label={`More for ${doc.title}`} items={items(doc)} />
              </Row>); })}</Rows>}
      {own && data && <More title="Share with channel add-ons"><Collections key={own.id} spaceId={spaceId} session={session} projectId={own.id} documents={data} /></More>}
      {fresh && <Dialog wide title={`Update ${fresh.doc.title}?`} onClose={() => setFresh(null)}>
        <p className="n-lead">This is what the page says now. It replaces what bots know from it.</p>
        <Field label="Text"><TextArea rows={10} value={fresh.text} onChange={(event) => setFresh({ ...fresh, text: event.target.value })} /></Field>
        {fresh.preview.warnings.length > 0 && <Note tone="warn">{fresh.preview.warnings.join(" ")}</Note>}
        {failed && <Note tone="bad">{failed}</Note>}
        <div className="n-dialog-end"><Button onClick={() => setFresh(null)}>Not now</Button><Button tone="dark" busy={busy === "update"} disabled={!fresh.text.trim()} onClick={() => void act("update", async () => {
          const { doc, preview, text } = fresh;
          await applyWebsiteKnowledgeRefresh(spaceId, doc.id, doc.project_id!, session, { title: doc.title, content: text, requested_url: preview.requested_url, final_url: preview.final_url, preview_sha256: preview.preview_sha256, preview_token: preview.preview_token, refresh_operation_id: preview.refresh_operation_id!, expected_source_revision: preview.expected_source_revision! });
          checks.current.delete(doc.id); setFresh(null); await reload();
        }, "Updated")}>Update</Button></div>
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
  const decide = (bot: Project, row: LearningSuggestion, answer: "approve" | "reject") => void act(`${row.id}:${answer}`, async () => { try { await decideLearning(spaceId, bot.id, row.id, answer, session); } finally { await reload(); } }, answer === "approve" ? "Kept" : "Not kept");
  return (
    <div>
      <Rows label="Waiting for your OK">{data.map(({ bot, row }) => (
        <Row key={row.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} space={bot.role === "space"} size={28} />} title={factSentence(row)} sub={`Taught to ${bot.role === "space" ? "Space bot" : bot.name}, ${shortTime(row.created_at)}`}>
          <Button busy={busy === `${row.id}:reject`} onClick={() => decide(bot, row, "reject")}>No</Button><Button tone="line" busy={busy === `${row.id}:approve`} onClick={() => decide(bot, row, "approve")}>Keep</Button>
        </Row>))}</Rows>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}
