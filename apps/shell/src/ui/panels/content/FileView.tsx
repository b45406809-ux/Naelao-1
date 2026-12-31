"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import type { WorkspaceFileContent } from "@/lib/api";
import { listWorkspaceFileHistory, restoreWorkspaceFile, type SessionCredentials } from "@/lib/api";
import { historyIsPartial, currentHash, restorable, timelineRows } from "@/lib/workspace-timeline";
import { relativeTime } from "@/lib/relativeTime";
import { Button, Empty, Failed, IconButton, Input, Loading, Menu, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { HtmlPreviewFrame } from "../../chat/HtmlPreviewFrame";
import { Markdown } from "../../chat/Markdown";
import { useSession } from "../../shell/SessionContext";
import { usePartLocks } from "./locks";
import { cellMessage, clauses, columnName, decisionMessage, extension, fileKind, fileName, fileSize, hasSuggestions, parseTable } from "./files";
import { t as st } from "@/lib/i18n/screens/content";

export interface FileEntry {
  key: string;
  path: string;
  size: number;
  /** Empty when the server does not say. */
  at: string;
  /** Who made or keeps it. */
  owner: string;
  /** Set when the file lives in a bot's folder, which keeps its versions. */
  botId?: string;
  read: () => Promise<WorkspaceFileContent>;
  remove?: () => Promise<void>;
}

const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif" };

function toBlob(file: WorkspaceFileContent): Blob {
  if (file.encoding !== "base64") return new Blob([file.content ?? ""], { type: file.content_type ?? "text/plain" });
  const bytes = Uint8Array.from(atob(file.content ?? ""), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: file.content_type ?? "application/octet-stream" });
}

function useBlobUrl(file: WorkspaceFileContent | null) {
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!file || file.too_large || file.content === undefined) { setUrl(null); return; }
    const next = URL.createObjectURL(toBlob(file));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

export function FileView({ file, spaceId, session, onBack, onRemoved }: { file: FileEntry; spaceId: string; session: SessionCredentials; onBack: () => void; onRemoved: () => void }) {
  const { say, confirm } = useFeedback();
  const { draft, showChat } = useSession();
  const { data, error, reload } = useLoad(file.read, [file.key]);
  const url = useBlobUrl(data);
  const name = fileName(file.path);
  const ask = (text: string) => { draft(text); showChat(); };
  const share = async () => {
    if (!data) return;
    const blob = toBlob(data);
    try { await navigator.share({ files: [new File([blob], name, { type: blob.type })] }); } catch { /* the person closed the share sheet */ }
  };
  // Browsers can share pictures, PDFs and text, not every kind of file.
  const canShare = Boolean(url && data && typeof navigator !== "undefined" && navigator.canShare?.({ files: [new File(["x"], name, { type: toBlob(data).type })] }));
  return (
    <div className="n-stack">
      <div className="n-line" style={{ flexWrap: "nowrap" }}>
        <IconButton icon="back" label={st("content.file.all")} onClick={onBack} />
        <span className="n-row-text" style={{ flex: "1 1 0" }}><strong style={{ overflowWrap: "anywhere" }}>{name}</strong><span className="n-row-sub">{[file.owner, file.at && relativeTime(file.at), fileSize(file.size)].filter(Boolean).join(", ")}</span></span>
        {url && <a className="n-btn line" href={url} download={name}>{st("content.file.download")}</a>}
        <Menu label={st("content.moreFor", { name })} items={[
          canShare && { label: st("content.file.share"), icon: "external", onSelect: () => void share() },
          { label: st("content.file.askChange"), icon: "edit", onSelect: () => ask(`Change ${file.path}: `) },
          file.remove && { label: st("content.delete"), icon: "trash", bad: true, onSelect: () => confirm({
            title: st("content.deleteNamed", { name }), text: st("content.file.noUndo"), yes: st("content.delete"), red: true,
            run: async () => { await file.remove!(); say(t("t.fileGone")); onRemoved(); },
          }) },
        ]} />
      </div>
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed>
        : !data ? <Loading rows={5} />
          : <Preview file={{ ...data, path: file.path }} url={url} onAsk={ask} owner={{ spaceId, session, botId: file.botId }} />}
      {file.botId && <Versions file={file} botId={file.botId} spaceId={spaceId} session={session} onRestored={() => void reload()} />}
    </div>
  );
}

const PAPER: React.CSSProperties = { maxWidth: 680, margin: "0 auto", padding: "24px clamp(16px, 5%, 40px)", borderRadius: 8, background: "var(--card)", border: "1px solid var(--line)" };

interface Owner { spaceId: string; session: SessionCredentials; botId: string | undefined }
function Preview({ file, url, onAsk, owner }: { file: WorkspaceFileContent; url: string | null; onAsk: (text: string) => void; owner: Owner }) {
  const name = fileName(file.path), end = extension(file.path), kind = fileKind(file.path), text = file.content ?? "";
  if (file.too_large) return <Note tone="warn">{st("content.file.tooLarge")}</Note>;
  if (kind === "image" && url) {
    const src = file.encoding === "base64" ? `data:${file.content_type ?? IMAGE_TYPES[end] ?? "image/png"};base64,${text}` : `data:${IMAGE_TYPES[end]};charset=utf-8,${encodeURIComponent(text)}`;
    // eslint-disable-next-line @next/next/no-img-element -- the picture is already in memory.
    return <img src={src} alt={name} style={{ maxWidth: "100%", maxHeight: "70vh", margin: "0 auto", borderRadius: 14 }} />;
  }
  if (file.encoding === "base64") {
    return end === "pdf" && url ? <iframe title={name} src={url} style={{ width: "100%", height: "70vh", border: "1px solid var(--line)", borderRadius: 14 }} />
      : <Empty title={st("content.file.noPreview")}>{st("content.file.downloadToOpen")}</Empty>;
  }
  if (!text.trim()) return <Empty title={st("content.file.empty")} />;
  if (kind === "page") return <HtmlPreviewFrame html={text} title={name} height="70vh" />;
  if (hasSuggestions(file.path, text)) return <Suggestions key={text} path={file.path} text={text} onAsk={onAsk} owner={owner} />;
  if (end === "csv" || end === "tsv") return <Sheet key={text} path={file.path} rows={parseTable(text, end === "tsv" ? "\t" : ",")} onAsk={onAsk} />;
  return <div className="n-soft" style={{ padding: "clamp(10px, 3%, 24px)", borderRadius: 18, background: "var(--soft)" }}><div style={PAPER}>{end === "md" ? <Markdown text={text} /> : <pre className="n-pre" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{text}</pre>}</div></div>;
}

function Suggestions({ path, text, onAsk, owner }: { path: string; text: string; onAsk: (text: string) => void; owner: Owner }) {
  const locks = usePartLocks({ ...owner, path });
  const parts = React.useMemo(() => clauses(text), [text]);
  const [choices, setChoices] = React.useState<Record<number, "accept" | "keep">>({});
  const changed = parts.filter((part) => part.changed), decided = Object.keys(choices).length;
  return (
    <div className="n-stack">
      <div className="n-line"><span className="n-grey n-small">{st("content.file.suggested", { count: changed.length })}</span>
        <span className="n-push n-line">
          {decided < changed.length && <Button size="small" onClick={() => { setChoices(Object.fromEntries(changed.map((part) => [part.index, "accept" as const]))); changed.forEach((part) => locks.hold(part.index)); }}>{st("content.file.acceptAll")}</Button>}
          <Button size="small" tone="dark" disabled={!decided} onClick={() => { void locks.release(); onAsk(decisionMessage(path, choices)); }}>{st("content.file.askSave")}</Button>
        </span>
      </div>
      {parts.map((part) => {
        const body = part.pieces.map((piece, index) => piece.kind === "old" ? <del key={index} style={{ color: "var(--grey)" }}>{piece.text}</del>
          : piece.kind === "new" ? <ins key={index} style={{ textDecoration: "none", background: "rgba(var(--c-green),.16)", borderRadius: 4, padding: "0 3px" }}>{piece.text}</ins> : piece.text);
        const choice = choices[part.index];
        return part.changed ? (
          <section key={part.index} className="n-box n-stack" aria-label={st("content.file.part", { number: part.index + 1 })}>
            <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{body}</p>
            <div className="n-line">{(["accept", "keep"] as const).map((value) => (
              <button key={value} type="button" className="n-chip" aria-pressed={choice === value} onClick={() => { locks.hold(part.index); setChoices((now) => ({ ...now, [part.index]: value })); }}>{value === "accept" ? st("content.file.accept") : st("content.file.keepOld")}</button>
            ))}{locks.taken[part.index] && <span className="n-small n-grey" role="status">{locks.taken[part.index]}</span>}</div>
          </section>
        ) : <p key={part.index} style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{body}</p>;
      })}
    </div>
  );
}

const HEAD_CELL: React.CSSProperties = { position: "sticky", top: 0, padding: "6px 8px", background: "var(--soft)", color: "var(--grey)", fontWeight: 400, fontSize: 12, textAlign: "center" };

function Sheet({ path, rows, onAsk }: { path: string; rows: string[][]; onAsk: (text: string) => void }) {
  const [cell, setCell] = React.useState<[number, number]>([0, 0]);
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const at = (y: number, x: number) => `${columnName(x)}${y + 1}`;
  const address = at(cell[0], cell[1]), saved = rows[cell[0]]?.[cell[1]] ?? "";
  const set = (value: string) => setEdits((now) => { const next = { ...now }; if (value === saved) delete next[address]; else next[address] = value; return next; });
  const count = Object.keys(edits).length;
  return (
    <div className="n-stack">
      <div className="n-line" style={{ flexWrap: "nowrap" }}>
        <span className="n-pill" style={{ minWidth: 44, justifyContent: "center" }}>{address}</span>
        <Input aria-label={st("content.file.valueOf", { cell: address })} value={edits[address] ?? saved} onChange={(event) => set(event.target.value)} />
        {count > 0 && <Button tone="dark" onClick={() => onAsk(cellMessage(path, edits))}>{st("content.file.askSaveCount", { count })}</Button>}
      </div>
      <div style={{ overflow: "auto", maxHeight: "60vh", border: "1px solid var(--line)", borderRadius: 14 }}>
        <table style={{ borderCollapse: "collapse", fontSize: 13, minWidth: "100%" }}>
          <thead><tr><th style={HEAD_CELL}><span className="n-sr">{st("content.file.row")}</span></th>{Array.from({ length: columns }, (_, x) => <th key={x} scope="col" style={HEAD_CELL}>{columnName(x)}</th>)}</tr></thead>
          <tbody>{rows.map((row, y) => (
            <tr key={y}>
              <th scope="row" style={{ ...HEAD_CELL, position: "static" }}>{y + 1}</th>
              {Array.from({ length: columns }, (_, x) => {
                const on = cell[0] === y && cell[1] === x, key = at(y, x);
                return (
                  <td key={x} style={{ padding: 0, border: "1px solid var(--line)", background: key in edits ? "rgba(var(--c-green),.12)" : undefined, boxShadow: on ? "inset 0 0 0 2px var(--b-blue)" : undefined }}>
                    <button type="button" aria-label={`${key}: ${edits[key] ?? row[x] ?? st("content.file.emptyCell")}`} onClick={() => setCell([y, x])} style={{ display: "block", width: "100%", minWidth: 72, minHeight: 32, maxWidth: 320, padding: "6px 10px", border: 0, background: "none", color: "inherit", textAlign: "start", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: y === 0 ? 600 : 400 }}>{edits[key] ?? row[x] ?? ""}</button>
                  </td>
                );
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {rows.length > 500 && <p className="n-grey n-small">{st("content.file.firstRows")}</p>}
    </div>
  );
}

function Versions({ file, botId, spaceId, session, onRestored }: { file: FileEntry; botId: string; spaceId: string; session: SessionCredentials; onRestored: () => void }) {
  const { say, confirm } = useFeedback();
  const { data, error, reload } = useLoad(() => listWorkspaceFileHistory(spaceId, botId, file.path, session, { limit: 50 }), [spaceId, botId, file.path]);
  if (error) return <Failed onRetry={() => void reload()}>{st("content.file.versionsFailed")}</Failed>;
  if (!data) return null;
  const rows = timelineRows(data);
  if (rows.length === 0) return null;
  return (
    <Rows label={st("content.file.versions")}>
      {rows.map((row, index) => (
        <Row key={row.revision} title={index === 0 ? st("content.file.current") : new Date(row.updatedAt).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" })} sub={index === 0 ? [relativeTime(row.updatedAt), row.sizeLabel].filter(Boolean).join(", ") : row.sizeLabel}>
          {restorable(data, row.revision) && <Button size="small" tone="line" onClick={() => confirm({
            title: st("content.file.bringBackTitle"), text: st("content.file.bringBackText", { name: fileName(file.path), date: new Date(row.updatedAt).toLocaleString(dateLocale()) }), yes: st("content.file.bringBack"),
            run: async () => { await restoreWorkspaceFile(spaceId, botId, session, { path: file.path, revision: row.revision, expectedHash: currentHash(data) }); say(t("t.versionRestored")); void reload(); onRestored(); },
          })}>{st("content.file.restore")}</Button>}
        </Row>
      ))}
      {historyIsPartial(data) && <p className="n-grey n-small" style={{ padding: "10px 0" }}>{st("content.file.olderHidden")}</p>}
    </Rows>
  );
}
