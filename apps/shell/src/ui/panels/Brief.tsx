"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getArtifact, listAssistantFiles, listSharedFiles, listWorkspaceFiles, readAssistantFile, readSharedFile, readWorkspaceFile, type WorkspaceFileContent } from "@/lib/api";
import { FileView, RequestCard, requestOf, useCopy } from "../chat/cards";
import { Button, Empty, Failed, Loading, Menu, Note, PanelHead, useFeedback, useLoad } from "../kit";
import { Icon } from "../icons";
import { useEngine, useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { briefCandidates, decodeText, fileName, filesFromChat, glimpse, imageType, niceName, shortTime, visibleFiles } from "./bots/logic";
import type { PanelProps } from "./registry";
import { t as st } from "@/lib/i18n/screens/panels-a";

type Content = Omit<WorkspaceFileContent, "path" | "encoding"> & { encoding?: string; binary?: boolean };
interface Piece { key: string; name: string; at: string; type?: string | undefined; read: () => Promise<Content> }

/** The newest thing made here, ready to read. */
export default function Brief({ spaceId, session, bot, project, small }: PanelProps) {
  const engine = useEngine();
  const { openPanel, draft } = useSession();
  const { approvals, reloadApprovals } = useShell();
  const [picked, setPicked] = React.useState<string | null>(null);
  const botId = bot?.id, whole = bot?.role === "space";
  const stored = useLoad(async (): Promise<Piece[]> => {
    if (project) return visibleFiles((await listSharedFiles(spaceId, session, project.id)).data).map((file) => ({ key: file.path, name: file.path, at: "", read: () => readSharedFile(spaceId, session, project.id, file.path) }));
    if (!botId) return [];
    return briefCandidates(whole ? await listAssistantFiles(spaceId, session) : await listWorkspaceFiles(spaceId, botId, session)).map((file) => ({ key: file.path, name: file.path, at: file.uploaded, read: () => whole ? readAssistantFile(spaceId, file.path, session) : readWorkspaceFile(spaceId, botId, file.path, session) }));
  }, [spaceId, botId, project?.id]);
  const { reload } = stored;
  React.useEffect(() => {
    if (!engine.isLoading) return;
    const timer = setInterval(() => void reload(), 5000);
    return () => { clearInterval(timer); void reload(); };
  }, [engine.isLoading, reload]);

  const pieces = React.useMemo(() => {
    const here = filesFromChat(engine.messages).map((file): Piece => ({ key: `made:${file.id}`, name: file.name, at: file.at, type: file.type, read: () => getArtifact(spaceId, file.id, session) }));
    return [...here, ...(stored.data ?? [])].sort((a, b) => b.at.localeCompare(a.at));
  }, [engine.messages, stored.data, spaceId, session]);
  const piece = pieces.find((one) => one.key === picked) ?? pieces[0];
  const waiting = approvals.find((ask) => ask.session_id === engine.chatSessionId);

  return (
    <div className="n-stack" style={{ minHeight: "100%" }}>
      {small && <PanelHead title={st("panelsA.brief.title")} />}
      {piece ? <Reader key={piece.key} piece={piece} small={small} onFiles={() => openPanel("files")}
        more={pieces.length > 1 && !small ? <Menu label={st("panelsA.brief.otherFiles")} items={pieces.slice(0, 12).map((one) => ({ label: niceName(one.name), icon: one.key === piece.key ? "check" as const : "file" as const, onSelect: () => setPicked(one.key) }))} /> : null} />
        : stored.error ? <Failed onRetry={() => void reload()}>{stored.error}</Failed>
          : !stored.data && stored.loading ? <Loading rows={4} />
            : engine.isLoading ? <Empty title={st("panelsA.brief.working")}><span>{st("panelsA.brief.workingText")}</span></Empty>
              : <Empty title={st("panelsA.brief.nothing")}><span>{bot && !whole ? st("panelsA.brief.nothingText", { name: bot.name }) : st("panelsA.brief.nothingTextBot")}</span>{!small && <Button tone="line" onClick={() => draft("Write me a short brief about ")}>{st("panelsA.brief.ask")}</Button>}</Empty>}
      {waiting && !small && <div style={{ marginTop: "auto" }}><RequestCard key={waiting.id} spaceId={spaceId} session={session} request={requestOf(waiting)} who={(!whole && bot?.name) || st("panelsA.spaceBot")} onDone={(resume) => { engine.approvalAnswered(waiting.id, resume); reloadApprovals(); }} /></div>}
    </div>
  );
}

function Reader({ piece, small, more, onFiles }: { piece: Piece; small: boolean; more: React.ReactNode; onFiles: () => void }) {
  const { say } = useFeedback();
  const copy = useCopy();
  const { data, error, reload } = useLoad(piece.read, [piece.key, piece.at]);
  const name = fileName(piece.name);
  const text = data ? decodeText(data) : null, picture = imageType(name);
  const blob = React.useMemo(() => {
    if (!data?.content) return null;
    const type = picture ?? data.content_type ?? piece.type ?? "text/plain";
    return new Blob([data.encoding === "base64" ? Uint8Array.from(atob(data.content), (char) => char.charCodeAt(0)) : data.content], { type });
  }, [data, picture, piece.type]);
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => { if (!blob) { setUrl(null); return; } const next = URL.createObjectURL(blob); setUrl(next); return () => URL.revokeObjectURL(next); }, [blob]);
  const file = blob && typeof navigator !== "undefined" ? new File([blob], name, { type: blob.type }) : null;
  const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  const heading = text !== null && /\.(md|markdown)$/i.test(name) && /^\s*#\s/.test(text);
  return (
    <>
      <div className="n-line" style={{ justifyContent: "space-between" }}>
        <span className="n-line n-small n-grey" style={{ flex: "1 1 140px", minWidth: 0, flexWrap: "nowrap" }}><Icon name="file" size={16} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{[name, piece.at && shortTime(piece.at)].filter(Boolean).join(", ")}</span></span>
        {!small && <span className="n-line">
          {canShare && file ? <Button size="small" tone="soft" onClick={() => void navigator.share({ files: [file] }).catch((cause: unknown) => { if (!(cause instanceof DOMException && cause.name === "AbortError")) say(t("t.shareFailed")); })}>{st("panelsA.brief.share")}</Button> : text !== null && <Button size="small" tone="soft" onClick={() => copy(text)}>{st("panelsA.copy")}</Button>}
          {url && <a className="n-btn soft small" href={url} download={name}>{st("panelsA.brief.download")}</a>}
          <Button size="small" tone="soft" onClick={onFiles}>{st("panelsA.brief.openInFiles")}</Button>{more}
        </span>}
      </div>
      {!heading && !small && <PanelHead title={niceName(name)} />}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} />
        // eslint-disable-next-line @next/next/no-img-element -- a file from the person's own storage, not a site asset
        : picture && url && !data.too_large ? <img src={url} alt={niceName(name)} style={{ maxWidth: "100%", borderRadius: 12 }} />
          : small ? text ? <p className="n-grey n-small" style={{ margin: 0, overflowWrap: "anywhere" }}><strong style={{ color: "var(--ink)" }}>{niceName(name)}</strong><br />{/\.html?$/i.test(name) ? st("panelsA.brief.page") : glimpse(text)}</p> : <Note>{st("panelsA.brief.openIt")}</Note>
            : <FileView name={name} height={560} interactive file={{ content: text, content_type: data.content_type ?? piece.type, binary: data.binary ?? (Boolean(data.content) && text === null), too_large: data.too_large }} />}
    </>
  );
}
