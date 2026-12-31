"use client";

// Named sets of a bot's documents that a channel add-on may look things up in. Nothing leaves the bot until someone picks it here.

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  getExternalKnowledgePublicationSources, listExternalKnowledgePublicationEvents, listExternalKnowledgePublications, listSpaceSharedChannelKnowledge, listSpaceTemplateInstallations, publishExternalKnowledge,
  searchExternalKnowledgePublication, setExternalKnowledgePublicationArchived, setSpaceSharedChannelKnowledge, unpublishExternalKnowledge,
  type ExternalKnowledgePublication, type ExternalKnowledgePublicationEvent, type ExternalKnowledgeSearchPreviewResult, type KbDocument, type SpaceSharedChannelKnowledgeInstallation,
} from "@/lib/api";
import { Button, Dialog, Failed, Field, Input, Loading, Menu, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { shortTime } from "../bots/logic";
import { useAct, type Scope } from "../bots/parts";
import { cleanPassage, collectionId, isCollectionId } from "./knowledge";
import { t as st } from "@/lib/i18n/screens/content";

const EVENT = { published: "content.event.published", updated: "content.changed", archived: "content.event.archived", restored_as_draft: "content.event.restored", deleted: "content.event.deleted" } as const satisfies Record<ExternalKnowledgePublicationEvent["action"], string>;
interface Draft { id: string; name: string; documents: string[]; revision: number; fixed: boolean }

export function Collections({ spaceId, session, projectId, documents }: Scope & { projectId: string; documents: KbDocument[] }) {
  const { confirm, say } = useFeedback();
  const { busy, error: failed, act } = useAct();
  const { data, error, reload } = useLoad(async () => {
    // The channel part is for owners and admins; the rest still works when it is refused.
    const [collections, channels, templates] = await Promise.allSettled([listExternalKnowledgePublications(spaceId, projectId, session), listSpaceSharedChannelKnowledge(spaceId, projectId, session), listSpaceTemplateInstallations(spaceId, session)]);
    if (collections.status === "rejected") throw collections.reason;
    const wanted: Record<string, string[]> = {};
    if (templates.status === "fulfilled") for (const item of templates.value.installations) for (const [extension, ids] of Object.entries(item.extension_requirements_review?.project_knowledge_selections?.[projectId] ?? {})) wanted[extension] = [...new Set([...(wanted[extension] ?? []), ...ids])];
    const list = channels.status === "fulfilled" ? channels.value : [];
    // A template's choice names an add-on, so it only counts when that add-on is here once.
    return { collections: collections.value, channels: list.map((item) => list.filter((other) => other.extension_id === item.extension_id).length === 1 && wanted[item.extension_id]?.length ? { ...item, activation_selected_publication_ids: wanted[item.extension_id]! } : item) };
  }, [spaceId, projectId]);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [history, setHistory] = React.useState<{ name: string; events: ExternalKnowledgePublicationEvent[] } | null>(null);
  const [trying, setTrying] = React.useState<ExternalKnowledgePublication | null>(null);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={2} />;
  const ready = documents.filter((doc) => doc.status === "indexed");
  const edit = (item: ExternalKnowledgePublication) => void act(item.id, async () => {
    const sources = await getExternalKnowledgePublicationSources(spaceId, projectId, item.id, session);
    if (sources.revision !== item.revision) { await reload(); throw new Error(st("content.sets.justChanged")); }
    setDraft({ id: item.id, name: item.name, documents: sources.document_ids, revision: item.revision, fixed: true });
  });
  const putAway = async (item: ExternalKnowledgePublication, archived: boolean) => { try { await setExternalKnowledgePublicationArchived(spaceId, projectId, item.id, session, item.revision, archived); } finally { await reload(); } };
  const save = (next: Draft) => confirm({
    title: st(next.documents.length ? "content.sets.shareTitle" : "content.sets.stopTitle", { name: next.name }), yes: st(next.documents.length ? "content.sets.share" : "content.sets.stopShare"),
    text: st(next.documents.length ? "content.sets.shareText" : "content.sets.stopText"),
    run: async () => { try { await publishExternalKnowledge(spaceId, projectId, next.id, session, { name: next.name.trim(), document_ids: next.documents, expected_revision: next.revision }); } finally { await reload(); } setDraft(null); say(t("t.saved")); },
  });
  const make = (id = "") => setDraft({ id, name: id ? id.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase()) : "", documents: [], revision: 0, fixed: Boolean(id) });
  return (
    <div className="n-stack">
      <p className="n-lead">{st("content.sets.intro")}</p>
      {data.collections.length > 0 && <Rows label={st("content.sets.yours")}>{data.collections.map((item) => (
        <Row key={item.id} title={item.name} sub={item.archived ? st("content.event.archived") : st("content.sets.documents", { count: item.document_count, time: shortTime(item.updated_at) })}>
          {!item.archived && <Button size="small" tone="line" busy={busy === item.id} onClick={() => edit(item)}>{st("content.change")}</Button>}
          <Menu label={st("content.moreFor", { name: item.name })} items={[
            !item.archived && { label: st("content.sets.try"), icon: "search", onSelect: () => setTrying(item) },
            { label: st("content.sets.history"), icon: "clock", onSelect: () => void act(item.id, async () => setHistory({ name: item.name, events: await listExternalKnowledgePublicationEvents(spaceId, projectId, item.id, session) })) },
            item.archived ? { label: st("content.sets.bringBack"), icon: "refresh", onSelect: () => void act(item.id, () => putAway(item, false), st("content.sets.back")) }
              : { label: st("content.sets.putAway"), icon: "folder", onSelect: () => confirm({ title: st("content.sets.putAwayTitle", { name: item.name }), text: st("content.sets.putAwayText"), yes: st("content.sets.putAway"), run: () => putAway(item, true) }) },
            !item.archived && { label: st("content.delete"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("content.deleteNamed", { name: item.name }), text: st("content.sets.deleteText"), yes: st("content.delete"), red: true, run: async () => { try { await unpublishExternalKnowledge(spaceId, projectId, item.id, session, item.revision); } finally { await reload(); } } }) },
          ]} />
        </Row>))}</Rows>}
      {data.channels.length > 0 && <Rows label={st("content.sets.channels")}>{data.channels.map((item) => <ChannelAccess key={`${item.instance_id}:${item.revision}`} item={item} collections={data.collections} onMake={make}
        onSave={async (ids) => { try { await setSpaceSharedChannelKnowledge(spaceId, projectId, item.instance_id, session, item.revision, ids); } finally { await reload(); } }} />)}</Rows>}
      <div><Button tone="line" icon="plus" disabled={ready.length === 0} onClick={() => make()}>{st("content.sets.new")}</Button>{ready.length === 0 && <span className="n-grey n-small">{" "}{st("content.sets.addFirst")}</span>}</div>
      {failed && <Note tone="bad">{failed}</Note>}
      {draft && <Dialog title={draft.revision ? st("content.sets.changeTitle", { name: draft.name }) : st("content.sets.new")} onClose={() => setDraft(null)}>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); save(draft); }}>
          <Field label={st("content.name")}><Input value={draft.name} placeholder={st("content.sets.namePlaceholder")} onChange={(event) => setDraft({ ...draft, name: event.target.value, ...(draft.fixed ? {} : { id: collectionId(event.target.value) }) })} /></Field>
          <div role="group" aria-label={st("content.sets.documentsLabel")}>{ready.map((doc) => <label key={doc.id} className="n-line" style={{ flexWrap: "nowrap", padding: "6px 0" }}><input type="checkbox" checked={draft.documents.includes(doc.id)} onChange={(event) => setDraft({ ...draft, documents: event.target.checked ? [...draft.documents, doc.id] : draft.documents.filter((id) => id !== doc.id) })} /><span>{doc.title}</span></label>)}</div>
          {!draft.revision && <More title={st("content.sets.forMakers")}><Field label={st("content.sets.fixedName")} hint={st("content.sets.fixedHint")}><Input value={draft.id} onChange={(event) => setDraft({ ...draft, id: event.target.value, fixed: true })} /></Field></More>}
          <div className="n-dialog-end"><Button onClick={() => setDraft(null)}>{st("content.cancel")}</Button><Button type="submit" tone="dark" disabled={!draft.name.trim() || !isCollectionId(draft.id) || (!draft.revision && draft.documents.length === 0)}>{st("content.save")}</Button></div>
        </form>
      </Dialog>}
      {history && <Dialog title={st("content.sets.historyOf", { name: history.name })} onClose={() => setHistory(null)}>
        {history.events.length ? <Rows>{history.events.map((event) => <Row key={event.event_id} title={st(EVENT[event.action])} sub={new Date(event.created_at).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })} />)}</Rows> : <p className="n-lead">{st("content.sets.noHistory")}</p>}
        <div className="n-dialog-end"><Button tone="dark" onClick={() => setHistory(null)}>{st("content.close")}</Button></div>
      </Dialog>}
      {trying && <TryIt spaceId={spaceId} session={session} projectId={projectId} item={trying} onClose={() => setTrying(null)} />}
    </div>
  );
}

function TryIt({ spaceId, session, projectId, item, onClose }: Scope & { projectId: string; item: ExternalKnowledgePublication; onClose: () => void }) {
  const { busy, error, act } = useAct();
  const [query, setQuery] = React.useState("");
  const [found, setFound] = React.useState<ExternalKnowledgeSearchPreviewResult["data"] | null>(null);
  return (
    <Dialog title={st("content.sets.tryTitle", { name: item.name })} onClose={onClose}>
      <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); void act("try", async () => setFound((await searchExternalKnowledgePublication(spaceId, projectId, item.id, session, { expected_revision: item.revision, query: query.trim() })).data)); }}>
        <Input aria-label={st("content.sets.question")} placeholder={st("content.sets.questionPlaceholder")} value={query} onChange={(event) => setQuery(event.target.value)} /><Button type="submit" tone="dark" busy={busy === "try"} disabled={!query.trim()}>{st("content.sets.look")}</Button>
      </form>
      {error && <Note tone="bad">{error}</Note>}
      {found && (found.length ? <Rows>{found.map((one) => <Row key={one.chunk_id} title={one.title} sub={cleanPassage(one.content)} />)}</Rows> : <p className="n-lead">{st("content.sets.noAnswer")}</p>)}
      <div className="n-dialog-end"><Button onClick={onClose}>{st("content.close")}</Button></div>
    </Dialog>
  );
}

function ChannelAccess({ item, collections, onSave, onMake }: { item: SpaceSharedChannelKnowledgeInstallation; collections: ExternalKnowledgePublication[]; onSave: (ids: string[]) => Promise<void>; onMake: (id: string) => void }) {
  const { busy, error, act } = useAct();
  const usable = collections.filter((one) => !one.archived && item.declared_publication_ids.includes(one.id));
  const start = (item.configured ? item.granted_publication_ids : item.activation_selected_publication_ids ?? []).filter((id) => usable.some((one) => one.id === id));
  const [ids, setIds] = React.useState(start);
  const missing = item.declared_publication_ids.filter((id) => !collections.some((one) => one.id === id && !one.archived));
  const changed = usable.filter((one) => item.granted_publications?.some((grant) => grant.id === one.id && grant.revision !== one.revision));
  return (
    <div className="n-row" style={{ display: "block" }}>
      <strong>{item.name}</strong>
      <div className="n-stack" style={{ gap: 8, marginTop: 6 }}>
        {usable.map((one) => <label key={one.id} className="n-line"><input type="checkbox" checked={ids.includes(one.id)} onChange={(event) => setIds((now) => event.target.checked ? [...now, one.id] : now.filter((id) => id !== one.id))} /><span>{one.name}</span></label>)}
        {missing.map((id) => <span key={id} className="n-line n-small n-grey">{st("content.sets.asksFor", { id })}<Button size="small" tone="line" onClick={() => onMake(id)}>{st("content.sets.make")}</Button></span>)}
        {changed.length > 0 && <Note tone="warn">{st("content.sets.paused", { names: changed.map((one) => one.name).join(", ") })}</Note>}
        {!item.configured && usable.length > 0 && <span className="n-grey n-small">{st("content.sets.unsaved")}</span>}
        {usable.length + item.granted_publication_ids.length > 0 && <div><Button size="small" tone="line" busy={busy === "save"} onClick={() => void act("save", () => onSave(ids), ids.length ? st("content.sets.allowedDone") : st("content.sets.removed"))}>{st("content.save")}</Button></div>}
        {(item.grant_history?.length ?? 0) > 0 && <More title={st("content.sets.earlier")}>{item.grant_history!.map((event) => <span key={event.revision} className="n-small n-grey">{shortTime(event.created_at)}: {event.publication_ids.length ? event.publication_ids.map((id) => collections.find((one) => one.id === id)?.name ?? id).join(", ") : st("content.sets.nothing")}</span>)}</More>}
        {error && <Note tone="bad">{error}</Note>}
      </div>
    </div>
  );
}
