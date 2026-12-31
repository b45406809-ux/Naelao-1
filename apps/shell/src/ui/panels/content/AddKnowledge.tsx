"use client";

import * as React from "react";
import {
  cancelWebsiteKnowledgeCrawl, createKbDocument, getWebsiteKnowledgeCrawlCapability, getWebsiteKnowledgeCrawlStatus, listWebsiteConnections, previewKnowledgeFile, previewWebsiteKnowledgeCrawl, previewWebsiteKnowledgeSource,
  type WebsiteConnection, type WebsiteKnowledgeCrawlResult,
} from "@/lib/api";
import { knowledgeContentByteLength, knowledgeContentLimitBytes } from "@/lib/knowledge-upload-limits";
import { readKnowledgeSourceFile } from "@/lib/knowledge-pdf-preview";
import { Button, Empty, Failed, Field, Input, Loading, More, Note, Row, Rows, Segment, Select, TextArea, useLoad } from "../../kit";
import { useSession } from "../../shell/SessionContext";
import { useAct, type Scope } from "../bots/parts";
import { extension, parseTable } from "./files";
import { isPlainText, limitWords, needsReading, newDocument, titleOf, titleOfPage, type Source } from "./knowledge";
import { t } from "@/lib/i18n/screens/content";

type Way = "text" | "file" | "page";
const ways = (): ReadonlyArray<{ value: Way; label: string }> => [{ value: "text", label: t("content.way.write") }, { value: "file", label: t("content.way.file") }, { value: "page", label: t("content.way.page") }];

/** Adds text, a file or a web page. The person always sees the text before it is kept. */
export function AddKnowledge({ spaceId, session, projectId, bots, onAdded, onCancel }: Scope & {
  /** The bot or project this belongs to; without one the person may choose. */
  projectId?: string | undefined; bots: ReadonlyArray<{ id: string; name: string }>; onAdded: () => Promise<void>; onCancel: () => void;
}) {
  const { busy, error, setError, act } = useAct();
  const [way, setWay] = React.useState<Way>("text");
  const [owner, setOwner] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [text, setText] = React.useState("");
  const [source, setSource] = React.useState<Source>({ kind: "text" });
  const [fileName, setFileName] = React.useState("");
  const input = React.useRef<HTMLInputElement>(null);
  // The same key is sent again after a failure, so a retry never adds the thing twice.
  const key = React.useRef<string | null>(null);
  const place = projectId ?? (owner || undefined);
  const start = (next: Way) => { key.current = null; setWay(next); setSource({ kind: "text" }); setText(""); setFileName(""); setError(""); };
  const large = knowledgeContentByteLength(text.trim()) > knowledgeContentLimitBytes(place);

  const pick = (file: File) => act("read", async () => {
    key.current = null; setSource({ kind: "text" }); setText("");
    if (needsReading(file.name)) {
      const bytes = await readKnowledgeSourceFile(file, place);
      const preview = await previewKnowledgeFile(spaceId, session, { content: bytes, source_file_name: file.name, ...(place ? { project_id: place } : {}) });
      setSource({ kind: "file", bytes, preview }); setText(preview.content);
    } else {
      if (!isPlainText(file)) throw new Error(t("content.add.badFile"));
      if (file.size > knowledgeContentLimitBytes(place)) throw new Error(t("content.add.fileTooLarge", { limit: limitWords(place) }));
      const content = await file.text();
      if (!content.trim()) throw new Error(t("content.add.noText"));
      setText(content);
    }
    setTitle((now) => now || titleOf(file.name)); setFileName(file.name);
  });
  const save = () => act("save", async () => {
    key.current ??= crypto.randomUUID();
    const made = await createKbDocument(spaceId, session, newDocument(source, title.trim(), text.trim(), place, key.current));
    key.current = null;
    if (made.status === "failed") throw new Error(t("content.add.failed"));
    await onAdded();
  }, t("content.add.added"));
  const warnings = source.kind === "file" ? source.preview.extraction_warnings : source.kind === "page" ? source.preview.warnings : [];
  const table = /^(csv|xlsx)$/.test(extension(fileName));

  return (
    <div className="n-stack">
      <Segment label={t("content.add.what")} value={way} options={ways()} onChange={start} />
      {!projectId && <Field label={t("content.add.who")}>
        <Select value={owner} onChange={(event) => { start(way); setOwner(event.target.value); }}><option value="">{t("content.add.everyBot")}</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{t("content.add.onlyBot", { name: bot.name })}</option>)}</Select>
      </Field>}
      {way === "file" && <>
        <input ref={input} type="file" hidden aria-label={t("content.add.fileLabel")} accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.txt,.md,.csv,.json,.html,.xml,.log,.yaml,.yml,text/*" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void pick(file); }} />
        <div className="n-line"><Button tone="line" icon="upload" busy={busy === "read"} onClick={() => input.current?.click()}>{fileName ? t("content.add.chooseAnother") : t("content.add.chooseFile")}</Button><span className="n-grey n-small">{fileName || t("content.add.fileKinds", { limit: limitWords(place) })}</span></div>
      </>}
      {way === "page" && (place ? <PagePicker key={place} spaceId={spaceId} session={session} projectId={place} picked={source.kind === "page"} onPicked={(next) => { key.current = null; setSource(next); if (next.kind === "page") { setText(next.preview.content); setTitle((now) => now || titleOfPage(next.preview.final_url)); } else setText(""); }} />
        : <Note>{t("content.add.chooseBot")}</Note>)}
      {(way === "text" || source.kind !== "text" || fileName) && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <Field label={t("content.name")}><Input value={title} placeholder={t("content.add.titlePlaceholder")} onChange={(event) => { key.current = null; setTitle(event.target.value); }} /></Field>
          <Field label={way === "text" ? t("content.add.known") : t("content.add.checkText")}>
            <TextArea rows={8} value={text} placeholder={way === "text" ? t("content.add.textPlaceholder") : ""} onChange={(event) => { key.current = null; setText(event.target.value); }} />
          </Field>
          {table && <TablePreview text={text} separator={extension(fileName) === "csv" ? "," : "\t"} />}
          {source.kind === "page" && <a className="n-link n-small" href={source.preview.final_url} target="_blank" rel="noreferrer">{t("content.add.openPage")}</a>}
          {warnings.length > 0 && <Note tone="warn">{warnings.join(" ")}</Note>}
          {source.kind !== "text" && <p className="n-grey n-small">{t("content.add.within")}</p>}
          {large && <Note tone="warn">{t("content.add.tooLong", { limit: limitWords(place) })}{!place && ` ${t("content.add.oneBotLimit")}`}</Note>}
          <div className="n-line"><Button type="submit" tone="dark" busy={busy === "save"} disabled={!title.trim() || !text.trim() || large || Boolean(busy)}>{t("content.add")}</Button><Button onClick={onCancel}>{t("content.cancel")}</Button></div>
        </form>
      )}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

function TablePreview({ text, separator }: { text: string; separator: "," | "\t" }) {
  const rows = React.useMemo(() => parseTable(text, separator).slice(0, 20).map((row) => row.slice(0, 12)), [text, separator]);
  if (rows.length < 2) return null;
  return (
    <More title={t("content.add.asTable")}>
      <div style={{ overflow: "auto", maxHeight: 260 }}>
        <table className="n-table"><thead><tr>{rows[0]!.map((cell, x) => <th key={x} scope="col">{cell}</th>)}</tr></thead><tbody>{rows.slice(1).map((row, y) => <tr key={y}>{row.map((cell, x) => <td key={x}>{cell}</td>)}</tr>)}</tbody></table>
      </div>
      <p className="n-grey n-small">{t("content.add.firstRows")}</p>
    </More>
  );
}

/** A page can only be read from a website that was connected for this bot. */
function PagePicker({ spaceId, session, projectId, picked, onPicked }: Scope & { projectId: string; picked: boolean; onPicked: (source: Source) => void }) {
  const { openPanel } = useSession();
  const { busy, error, act } = useAct();
  const { data, error: broken, reload } = useLoad(async () => {
    const [sites, crawl] = await Promise.all([listWebsiteConnections(spaceId, session), getWebsiteKnowledgeCrawlCapability(spaceId, projectId, session).catch(() => ({ available: false }))]);
    return { sites: sites.filter((site) => site.project_id === projectId), canFind: crawl.available };
  }, [spaceId, projectId]);
  const [site, setSite] = React.useState<WebsiteConnection | null>(null);
  const [address, setAddress] = React.useState("");
  const chosen = site ?? data?.sites[0];
  const url = address || chosen?.start_url || "";
  if (broken) return <Failed onRetry={() => void reload()}>{broken}</Failed>;
  if (!data) return <Loading rows={2} />;
  if (!chosen) return <Empty title={t("content.site.none")}><span>{t("content.site.connectFirst")}</span><Button tone="line" onClick={() => openPanel("apps")}>{t("content.site.openApps")}</Button></Empty>;
  return (
    <div className="n-stack">
      {data.sites.length > 1 && <Field label={t("content.site.website")}><Select value={chosen.id} onChange={(event) => { setSite(data.sites.find((item) => item.id === event.target.value) ?? null); setAddress(""); onPicked({ kind: "text" }); }}>{data.sites.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>}
      <Field label={t("content.site.address")} hint={t("content.site.addressHint", { sites: chosen.origins.join(", ") || chosen.name })}><Input type="url" value={url} onChange={(event) => { setAddress(event.target.value); onPicked({ kind: "text" }); }} /></Field>
      <div><Button tone={picked ? "quiet" : "line"} busy={busy === "read"} disabled={!url.trim()} onClick={() => void act("read", async () => { const preview = await previewWebsiteKnowledgeSource(spaceId, projectId, session, { connection_id: chosen.id, url: url.trim() }); setAddress(preview.requested_url); onPicked({ kind: "page", connectionId: chosen.id, preview }); })}>{picked ? t("content.site.readAgain") : t("content.site.read")}</Button></div>
      {error && <Note tone="bad">{error}</Note>}
      {data.canFind && <FindPages key={chosen.id} spaceId={spaceId} session={session} projectId={projectId} connectionId={chosen.id} url={url} onChoose={(next) => { setAddress(next); onPicked({ kind: "text" }); }} />}
    </div>
  );
}

const PAGE_STATE = { preview_ready: "content.crawl.ready", failed: "content.crawl.failed", queued: "content.crawl.queued", blocked: "content.crawl.blocked", retryable: "content.crawl.later" } as const;
const pageState = (status: string) => { const key = (PAGE_STATE as Record<string, (typeof PAGE_STATE)[keyof typeof PAGE_STATE] | undefined>)[status]; return key ? t(key) : status.replaceAll("_", " "); };

/** Looks for linked pages on the same site. A search that is under way survives a reload. */
function FindPages({ spaceId, session, projectId, connectionId, url, onChoose }: Scope & { projectId: string; connectionId: string; url: string; onChoose: (url: string) => void }) {
  const { busy, error, act } = useAct();
  const store = `naelao:website-crawl:${spaceId}:${projectId}`;
  const [allowed, setAllowed] = React.useState(false);
  const [found, setFound] = React.useState<WebsiteKnowledgeCrawlResult | null>(null);
  const key = React.useRef<string | null>(null);
  const forget = () => { setFound(null); key.current = null; window.sessionStorage.removeItem(store); };
  React.useEffect(() => {
    let stale = false;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(store) ?? "null") as { operationId?: string; idempotencyKey?: string; connectionId?: string } | null;
      if (!saved?.operationId || !saved.idempotencyKey || saved.connectionId !== connectionId) return;
      getWebsiteKnowledgeCrawlStatus(spaceId, projectId, saved.operationId, session).then((next) => { if (!stale) { setFound(next); key.current = next.continuation_available ? saved.idempotencyKey! : null; } }).catch(() => window.sessionStorage.removeItem(store));
    } catch { window.sessionStorage.removeItem(store); }
    return () => { stale = true; };
  }, [spaceId, projectId, connectionId, session, store]);
  const look = () => act("look", async () => {
    key.current ??= crypto.randomUUID();
    const idempotencyKey = key.current;
    const next = await previewWebsiteKnowledgeCrawl(spaceId, projectId, session, { connection_id: connectionId, url: url.trim(), idempotency_key: idempotencyKey, max_pages: 8, max_depth: 2, owner_confirmed_site_terms: true });
    setFound(next);
    window.sessionStorage.setItem(store, JSON.stringify({ operationId: next.operation_id, idempotencyKey, connectionId }));
    if (!next.continuation_available) key.current = null;
  });
  return (
    <More title={t("content.crawl.more")} open={Boolean(found)}>
      <label className="n-line n-small" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}><input type="checkbox" checked={allowed} onChange={(event) => setAllowed(event.target.checked)} /><span>{t("content.crawl.consent")}</span></label>
      <div className="n-line">
        <Button tone="line" busy={busy === "look"} disabled={!allowed || !url.trim()} onClick={() => void look()}>{found?.continuation_available ? t("content.crawl.keep") : t("content.crawl.look")}</Button>
        {found && (found.continuation_available || found.status === "running" ? <Button busy={busy === "stop"} onClick={() => void act("stop", async () => { await cancelWebsiteKnowledgeCrawl(spaceId, projectId, found.operation_id, session); forget(); }, t("content.crawl.stopped"))}>{t("content.crawl.stop")}</Button> : <Button onClick={forget}>{t("content.crawl.clear")}</Button>)}
        <span className="n-grey n-small">{t("content.crawl.upTo")}</span>
      </div>
      {found && <Rows>{found.pages.map((page) => <Row key={page.requested_url} title={<span style={{ overflowWrap: "anywhere" }}>{page.requested_url.replace(/^https?:\/\//, "")}</span>} sub={pageState(page.status)}>{page.status === "preview_ready" && <Button size="small" tone="line" onClick={() => onChoose(page.requested_url)}>{t("content.crawl.choose")}</Button>}</Row>)}</Rows>}
      {error && <Note tone="bad">{error}</Note>}
    </More>
  );
}
