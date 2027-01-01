"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { withOlder } from "../live";
import {
  deleteArtifact, getArtifact, getAttachmentOcrSettings, getVideoFrameAnalysisSettings, listArtifactsPage, listAssistantFiles, listWorkspaceFiles, readAssistantFile, readWorkspaceFile,
  updateAttachmentOcrSettings, updateVideoFrameAnalysisSettings, type Project,
} from "@/lib/api";
import { listSharedFiles, readSharedFile } from "@/lib/api/shared-projects";
import { relativeTime } from "@/lib/relativeTime";
import { Button, Empty, Failed, IconButton, Loading, More, Note, PanelHead, Row, Rows, SearchField, Segment, Select, Switch, useFeedback, useLoad } from "../kit";
import { Icon } from "../icons";
import { useEngine, useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { FileView, type FileEntry } from "./content/FileView";
import { fileKind, fileName, fileSize, inFolder, type FileFilter } from "./content/files";
import { t as st } from "@/lib/i18n/screens/panels-a";

interface Listing { files: FileEntry[]; missing: string[]; next?: string | undefined; paged?: boolean }
const FILTERS = [{ value: "all", label: "panelsA.all" }, { value: "doc", label: "panelsA.files.docs" }, { value: "sheet", label: "panelsA.files.sheets" }, { value: "page", label: "panelsA.files.pages" }, { value: "image", label: "panelsA.files.images" }] as const;

export default function Files({ spaceId, session, bot, project, small }: PanelProps) {
  const shell = useShell();
  const { say } = useFeedback();
  const wholeSpace = !project && (!bot || bot.role === "space");
  const bots = React.useMemo<Project[]>(() => !wholeSpace ? (bot ? [bot] : []) : [...(shell.spaceBot ? [shell.spaceBot] : []), ...shell.bots], [wholeSpace, bot, shell.spaceBot, shell.bots]);
  const made = React.useCallback(async (cursor?: string): Promise<Listing> => {
    const page = await listArtifactsPage(spaceId, session, { limit: 50, ...(cursor ? { cursor } : {}) });
    return {
      missing: [], next: page.has_more ? page.next_cursor : undefined,
      files: page.data.map((item) => ({
        key: `made:${item.artifact_id}`, path: item.filename, size: item.size, at: item.uploaded, owner: st("panelsA.spaceBot"),
        read: async () => { const file = await getArtifact(spaceId, item.artifact_id, session); return { path: file.filename, content_type: file.content_type, ...(file.content === undefined ? {} : { content: file.content }), ...(file.too_large ? { too_large: true } : {}), ...(file.binary ? { encoding: "base64" as const } : {}) }; },
        remove: () => deleteArtifact(spaceId, item.artifact_id, session),
      })),
    };
  }, [spaceId, session]);

  const { data, error, reload, setData } = useLoad(async (): Promise<Listing> => {
    if (project) {
      const { data: files } = await listSharedFiles(spaceId, session, project.id);
      return { missing: [], files: files.map((file) => ({ key: file.path, path: file.path, size: file.size, at: "", owner: project.title, read: async () => {
        const { content, encoding, too_large } = await readSharedFile(spaceId, session, project.id, file.path);
        return { path: file.path, ...(content === undefined ? {} : { content }), ...(encoding === "base64" ? { encoding } : {}), ...(too_large ? { too_large } : {}) };
      } })) };
    }
    const sources: Array<{ name: string; load: () => Promise<Listing> }> = bots.map((owner) => ({ name: owner.name, load: async () => ({ missing: [], files: (await listWorkspaceFiles(spaceId, owner.id, session)).map((file) => ({
      key: `${owner.id}:${file.path}`, path: file.path, size: file.size, at: file.uploaded, owner: owner.name, botId: owner.id, read: () => readWorkspaceFile(spaceId, owner.id, file.path, session),
    })) }) }));
    if (wholeSpace) sources.push(
      { name: st("panelsA.spaceBot"), load: async () => ({ missing: [], files: (await listAssistantFiles(spaceId, session)).map((file) => ({ key: `space:${file.path}`, path: file.path, size: file.size, at: file.uploaded, owner: st("panelsA.spaceBot"), read: () => readAssistantFile(spaceId, file.path, session) })) }) },
      { name: st("panelsA.files.finished"), load: () => made() },
    );
    const results = await Promise.allSettled(sources.map((source) => source.load()));
    const good = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed && good.length === 0) throw failed.reason;
    return {
      files: good.flatMap((item) => item.files).sort((a, b) => b.at.localeCompare(a.at)),
      next: good.find((item) => item.next)?.next,
      missing: [...new Set(results.flatMap((result, index) => result.status === "rejected" ? [sources[index]!.name] : []))],
    };
  }, [spaceId, project?.id, bots.map((item) => item.id).join()], { merge: (shown, fresh) => shown.paged ? { ...fresh, files: withOlder(fresh.files, shown.files, (file) => file.key), next: shown.next, paged: true } : fresh });

  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<FileFilter>("all");
  const [owner, setOwner] = React.useState("");
  const [folder, setFolder] = React.useState("");
  const open = data?.files.find((file) => file.key === openKey);
  const { openPanel } = useSession();

  if (small) return (
    <>
      <PanelHead title={st("panelsA.files.title")} />
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading /> : data.files.length === 0 ? <p className="n-grey n-small">{st("panelsA.files.smallEmpty")}</p>
        : <Rows>{data.files.slice(0, 4).map((file) => <Row key={file.key} lead={<Icon name={fileKind(file.path) === "image" ? "screen" : "file"} />} title={fileName(file.path)} sub={[wholeSpace && file.owner, file.at && relativeTime(file.at)].filter(Boolean).join(", ") || fileSize(file.size)} onOpen={() => openPanel("files")} />)}</Rows>}
    </>
  );
  if (open) return <FileView key={open.key} file={open} spaceId={spaceId} session={session} onBack={() => setOpenKey(null)} onRemoved={() => { setOpenKey(null); void reload(); }} />;

  const words = query.trim().toLowerCase();
  const matching = (data?.files ?? []).filter((file) => (filter === "all" || fileKind(file.path) === filter) && (!owner || file.owner === owner) && (!words || file.path.toLowerCase().includes(words) || file.owner.toLowerCase().includes(words)));
  // Folders make sense inside one bot or project; across the Space the newest files come first.
  const browse = (!wholeSpace || Boolean(owner)) && !words && filter === "all";
  const here = browse ? inFolder(matching, folder) : { folders: [], files: matching };
  const owners = [...new Set((data?.files ?? []).map((file) => file.owner))];
  const loadMore = async () => {
    if (!data?.next) return;
    try { const page = await made(data.next); setData((now) => now && { ...now, files: [...now.files, ...page.files], next: page.next, paged: true }); }
    catch { say(t("t.restNotLoaded")); }
  };
  return (
    <div className="n-stack">
      <PanelHead title={st("panelsA.files.title")}>
        <Segment<FileFilter> label={st("panelsA.files.kind")} value={filter} options={FILTERS.map((item) => ({ value: item.value, label: st(item.label) }))} onChange={setFilter} />
        <UploadButton />
      </PanelHead>
      {data && data.files.length > 0 && (
        <div className="n-line" style={{ flexWrap: "nowrap" }}>
          <div style={{ flex: 1, minWidth: 0 }}><SearchField value={query} onChange={setQuery} placeholder={st("panelsA.findFile")} /></div>
          {owners.length > 1 && <Select aria-label={st("panelsA.files.whose")} value={owner} onChange={(event) => { setOwner(event.target.value); setFolder(""); }} style={{ width: "auto", maxWidth: 150 }}><option value="">{st("panelsA.files.everyone")}</option>{owners.map((name) => <option key={name}>{name}</option>)}</Select>}
          <IconButton icon="refresh" label={st("panelsA.files.check")} onClick={() => void reload()} />
        </div>
      )}
      {data && data.missing.length > 0 && <Failed onRetry={() => void reload()}>{st("panelsA.files.someMissing", { list: data.missing.join(", ") })}</Failed>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={4} />
        : data.files.length === 0 ? <Empty title={st("panelsA.files.noneTitle")}>{project ? st("panelsA.files.noneProject") : st("panelsA.files.noneText")}</Empty>
          : (
            <>
              {folder && browse && <div className="n-line">
                <button type="button" className="n-link" onClick={() => setFolder("")}>{st("panelsA.files.allFiles")}</button>
                {folder.split("/").map((part, index, parts) => <React.Fragment key={index}><Icon name="chevronRight" size={12} />{index === parts.length - 1 ? <strong>{part}</strong> : <button type="button" className="n-link" onClick={() => setFolder(parts.slice(0, index + 1).join("/"))}>{part}</button>}</React.Fragment>)}
              </div>}
              {here.folders.length + here.files.length === 0 ? <Empty title={st("panelsA.files.noMatch")}><Button tone="line" onClick={() => { setQuery(""); setFilter("all"); setOwner(""); setFolder(""); }}>{st("panelsA.files.showAll")}</Button></Empty>
                : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: "18px 14px" }}>
                  {here.folders.map((name) => <Tile key={`folder:${name}`} title={name} sub={st("panelsA.files.folder")} kind="folder" onOpen={() => setFolder(folder ? `${folder}/${name}` : name)} />)}
                  {here.files.map((file) => <Tile key={file.key} title={fileName(file.path)} sub={[wholeSpace && file.owner, file.at ? relativeTime(file.at) : fileSize(file.size)].filter(Boolean).join(", ")} kind={fileKind(file.path)} onOpen={() => setOpenKey(file.key)} />)}
                </div>}
              {data.next && <div><Button tone="line" onClick={() => void loadMore()}>{st("panelsA.files.older")}</Button></div>}
            </>
          )}
      {wholeSpace && <ReadingSettings spaceId={spaceId} session={session} />}
    </div>
  );
}

/** Its own component because the engine changes with every word of a reply. */
function UploadButton() {
  const engine = useEngine();
  const { showChat } = useSession();
  const { say } = useFeedback();
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple hidden aria-label={st("panelsA.files.toUpload")} onChange={async (event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (!files.length) return;
        await engine.attachFiles(files);
        showChat();
        say(t("t.addedToChat"));
      }} />
      <Button tone="line" icon="upload" busy={engine.uploading} onClick={() => input.current?.click()}>{st("panelsA.files.upload")}</Button>
    </>
  );
}

const LINE: React.CSSProperties = { display: "block", height: 4, borderRadius: 2, background: "var(--track)" };
function Tile({ title, sub, kind, onOpen }: { title: string; sub: string; kind: ReturnType<typeof fileKind> | "folder"; onOpen: () => void }) {
  const page = { width: 58, height: 74, padding: 9, borderRadius: 6, background: "var(--card)", border: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 6 } as const;
  return (
    <button type="button" onClick={onOpen} title={title} style={{ border: 0, padding: 0, background: "none", color: "inherit", textAlign: "start", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
      <span aria-hidden="true" style={{ height: 100, marginBottom: 4, borderRadius: 14, background: "var(--soft)", display: "grid", placeItems: "center", overflow: "hidden" }}>
        {kind === "doc" || kind === "page" ? <span style={page}><i style={{ ...LINE, width: "70%", background: kind === "doc" ? "var(--b-blue)" : "var(--b-purple)" }} />{[100, 100, 85, 100, 60].map((width, index) => <i key={index} style={{ ...LINE, width: `${width}%` }} />)}</span>
          : kind === "sheet" ? <span style={{ ...page, width: 84, height: 62, padding: 0, gap: 0, overflow: "hidden", display: "grid", gridTemplate: "repeat(5, 1fr) / repeat(4, 1fr)" }}>{Array.from({ length: 20 }, (_, index) => <i key={index} style={{ background: index < 4 ? "var(--b-green)" : undefined, borderRight: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }} />)}</span>
            : kind === "image" ? <svg width="84" height="62" viewBox="0 0 84 62"><rect width="84" height="62" rx="8" fill="var(--card)" stroke="var(--line)" /><circle cx="62" cy="18" r="6" fill="rgba(var(--c-orange),.6)" /><path d="M4 56l22-26 15 17 11-11 28 20z" fill="rgba(var(--c-green),.5)" /></svg>
              : <Icon name={kind === "folder" ? "folder" : "file"} size={30} />}
      </span>
      <strong style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</strong>
      <span className="n-grey" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sub}</span>
    </button>
  );
}

/** These send pictures to a model we no longer use, so they can be turned off here but not on. */
function ReadingSettings({ spaceId, session }: Pick<PanelProps, "spaceId" | "session">) {
  const { say } = useFeedback();
  const { data, reload } = useLoad(async () => {
    const [text, video] = await Promise.allSettled([getAttachmentOcrSettings(spaceId, session), getVideoFrameAnalysisSettings(spaceId, session)]);
    return { text: text.status === "fulfilled" && text.value.enabled, video: video.status === "fulfilled" && video.value.enabled };
  }, [spaceId]);
  if (!data?.text && !data?.video) return null;
  const off = async (update: typeof updateAttachmentOcrSettings) => { try { await update(spaceId, session, false); say(t("t.turnedOff")); void reload(); } catch { say(t("t.turnOffDenied")); } };
  return (
    <More title={st("panelsA.files.reading")}>
      {data.text && <Row title={st("panelsA.files.ocr")} sub={st("panelsA.files.ocrSub")}><Switch on label={st("panelsA.files.ocr")} onChange={() => void off(updateAttachmentOcrSettings)} /></Row>}
      {data.video && <Row title={st("panelsA.files.video")} sub={st("panelsA.files.videoSub")}><Switch on label={st("panelsA.files.video")} onChange={() => void off(updateVideoFrameAnalysisSettings)} /></Row>}
      <Note>{st("panelsA.files.offStays")}</Note>
    </More>
  );
}
