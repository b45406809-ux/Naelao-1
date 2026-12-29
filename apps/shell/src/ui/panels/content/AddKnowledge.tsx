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

type Way = "text" | "file" | "page";
const WAYS: ReadonlyArray<{ value: Way; label: string }> = [{ value: "text", label: "Write it" }, { value: "file", label: "File" }, { value: "page", label: "Web page" }];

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
      if (!isPlainText(file)) throw new Error("That kind of file cannot be read here. Use a PDF, Word, Excel, PowerPoint, picture or text file.");
      if (file.size > knowledgeContentLimitBytes(place)) throw new Error(`That file is too large. The limit is ${limitWords(place)}.`);
      const content = await file.text();
      if (!content.trim()) throw new Error("There is no text in that file.");
      setText(content);
    }
    setTitle((now) => now || titleOf(file.name)); setFileName(file.name);
  });
  const save = () => act("save", async () => {
    key.current ??= crypto.randomUUID();
    const made = await createKbDocument(spaceId, session, newDocument(source, title.trim(), text.trim(), place, key.current));
    key.current = null;
    if (made.status === "failed") throw new Error("That did not work. Press Add to try again.");
    await onAdded();
  }, "Added. Bots can use it once it has been read.");
  const warnings = source.kind === "file" ? source.preview.extraction_warnings : source.kind === "page" ? source.preview.warnings : [];
  const table = /^(csv|xlsx)$/.test(extension(fileName));

  return (
    <div className="n-stack">
      <Segment label="What to add" value={way} options={WAYS} onChange={start} />
      {!projectId && <Field label="Who can use it">
        <Select value={owner} onChange={(event) => { start(way); setOwner(event.target.value); }}><option value="">Every bot</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>Only {bot.name}</option>)}</Select>
      </Field>}
      {way === "file" && <>
        <input ref={input} type="file" hidden aria-label="File to add" accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.txt,.md,.csv,.json,.html,.xml,.log,.yaml,.yml,text/*" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void pick(file); }} />
        <div className="n-line"><Button tone="line" icon="upload" busy={busy === "read"} onClick={() => input.current?.click()}>{fileName ? "Choose another" : "Choose a file"}</Button><span className="n-grey n-small">{fileName || `PDF, Word, Excel, PowerPoint, text or a picture, up to ${limitWords(place)}`}</span></div>
      </>}
      {way === "page" && (place ? <PagePicker key={place} spaceId={spaceId} session={session} projectId={place} picked={source.kind === "page"} onPicked={(next) => { key.current = null; setSource(next); if (next.kind === "page") { setText(next.preview.content); setTitle((now) => now || titleOfPage(next.preview.final_url)); } else setText(""); }} />
        : <Note>Choose which bot reads the page first.</Note>)}
      {(way === "text" || source.kind !== "text" || fileName) && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <Field label="Name"><Input value={title} placeholder="2026 rate sheet" onChange={(event) => { key.current = null; setTitle(event.target.value); }} /></Field>
          <Field label={way === "text" ? "What bots should know" : "Check the text, and fix what was read wrong"}>
            <TextArea rows={8} value={text} placeholder={way === "text" ? "We only take jobs within 15 km of the depot." : ""} onChange={(event) => { key.current = null; setText(event.target.value); }} />
          </Field>
          {table && <TablePreview text={text} separator={extension(fileName) === "csv" ? "," : "\t"} />}
          {source.kind === "page" && <a className="n-link n-small" href={source.preview.final_url} target="_blank" rel="noreferrer">Open the page</a>}
          {warnings.length > 0 && <Note tone="warn">{warnings.join(" ")}</Note>}
          {source.kind !== "text" && <p className="n-grey n-small">Add it within 15 minutes, or it has to be read again.</p>}
          {large && <Note tone="warn">This is too long. The limit is {limitWords(place)}.{!place && " One bot on its own can keep up to 5 MB."}</Note>}
          <div className="n-line"><Button type="submit" tone="dark" busy={busy === "save"} disabled={!title.trim() || !text.trim() || large || Boolean(busy)}>Add</Button><Button onClick={onCancel}>Cancel</Button></div>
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
    <More title="See it as a table">
      <div style={{ overflow: "auto", maxHeight: 260 }}>
        <table className="n-table"><thead><tr>{rows[0]!.map((cell, x) => <th key={x} scope="col">{cell}</th>)}</tr></thead><tbody>{rows.slice(1).map((row, y) => <tr key={y}>{row.map((cell, x) => <td key={x}>{cell}</td>)}</tr>)}</tbody></table>
      </div>
      <p className="n-grey n-small">The first rows only. All of the text above is kept.</p>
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
  if (!chosen) return <Empty title="No website connected yet"><span>Connect the website first, then its pages can be read here.</span><Button tone="line" onClick={() => openPanel("apps")}>Open Apps</Button></Empty>;
  return (
    <div className="n-stack">
      {data.sites.length > 1 && <Field label="Website"><Select value={chosen.id} onChange={(event) => { setSite(data.sites.find((item) => item.id === event.target.value) ?? null); setAddress(""); onPicked({ kind: "text" }); }}>{data.sites.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>}
      <Field label="Page address" hint={`A page on ${chosen.origins.join(", ") || chosen.name}`}><Input type="url" value={url} onChange={(event) => { setAddress(event.target.value); onPicked({ kind: "text" }); }} /></Field>
      <div><Button tone={picked ? "quiet" : "line"} busy={busy === "read"} disabled={!url.trim()} onClick={() => void act("read", async () => { const preview = await previewWebsiteKnowledgeSource(spaceId, projectId, session, { connection_id: chosen.id, url: url.trim() }); setAddress(preview.requested_url); onPicked({ kind: "page", connectionId: chosen.id, preview }); })}>{picked ? "Read it again" : "Read the page"}</Button></div>
      {error && <Note tone="bad">{error}</Note>}
      {data.canFind && <FindPages key={chosen.id} spaceId={spaceId} session={session} projectId={projectId} connectionId={chosen.id} url={url} onChoose={(next) => { setAddress(next); onPicked({ kind: "text" }); }} />}
    </div>
  );
}

const PAGE_STATE: Record<string, string> = { preview_ready: "Can be added", failed: "Could not be read", queued: "Not looked at yet", blocked: "The site does not allow it", retryable: "Try again later" };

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
    <More title="Find more pages on this site" open={Boolean(found)}>
      <label className="n-line n-small" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}><input type="checkbox" checked={allowed} onChange={(event) => setAllowed(event.target.checked)} /><span>I may read this site, and its terms allow it.</span></label>
      <div className="n-line">
        <Button tone="line" busy={busy === "look"} disabled={!allowed || !url.trim()} onClick={() => void look()}>{found?.continuation_available ? "Keep looking" : "Look for pages"}</Button>
        {found && (found.continuation_available || found.status === "running" ? <Button busy={busy === "stop"} onClick={() => void act("stop", async () => { await cancelWebsiteKnowledgeCrawl(spaceId, projectId, found.operation_id, session); forget(); }, "Stopped. Nothing was added.")}>Stop</Button> : <Button onClick={forget}>Clear</Button>)}
        <span className="n-grey n-small">Up to 8 pages. You choose which to add.</span>
      </div>
      {found && <Rows>{found.pages.map((page) => <Row key={page.requested_url} title={<span style={{ overflowWrap: "anywhere" }}>{page.requested_url.replace(/^https?:\/\//, "")}</span>} sub={PAGE_STATE[page.status] ?? page.status.replaceAll("_", " ")}>{page.status === "preview_ready" && <Button size="small" tone="line" onClick={() => onChoose(page.requested_url)}>Choose</Button>}</Row>)}</Rows>}
      {error && <Note tone="bad">{error}</Note>}
    </More>
  );
}
