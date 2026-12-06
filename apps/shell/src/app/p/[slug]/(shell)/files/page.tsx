"use client";

// Files, rebuilt from the Live plan board (LPFiles / MFiles): every bot's project workspace files
// in one place, as a grid of typed cards with the bot that owns each. Choosing a bot opens its
// folder with a breadcrumb. The card under the grid shows the selected file's real details and a
// preview; the workspace API keeps no versions yet, so the board's restore list is replaced by an
// honest note. Upload happens in a bot's chat (the only upload path), so Upload links there.

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listProjects, listWorkspaceFiles, readWorkspaceFile, type Project, type WorkspaceFile, type WorkspaceFileContent } from "@/lib/api";
import { botHref } from "@/lib/bot-routes";
import { FileViewer } from "@/components/FileViewer";
import { LiveBotAvatar, LiveChips, LivePage, LivePageHeader, liveTime } from "@/components/live/LivePage";
import "@/app/live-content.css";

type Kind = "all" | "doc" | "sheet" | "page" | "image";
const KINDS: ReadonlyArray<{ key: Kind; label: string }> = [
  { key: "all", label: "All" },
  { key: "doc", label: "Docs" },
  { key: "sheet", label: "Sheets" },
  { key: "page", label: "Pages" },
  { key: "image", label: "Images" },
];

const KIND_COLOR: Record<Exclude<Kind, "all"> | "other", string> = {
  doc: "#2147C9",
  sheet: "#C2551A",
  page: "#6B3FC4",
  image: "#1F6B3A",
  other: "#5F636B",
};

function fileKind(path: string): Exclude<Kind, "all"> | "other" {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["md", "txt", "doc", "docx", "pdf", "rtf", "odt"].includes(ext)) return "doc";
  if (["csv", "tsv", "xls", "xlsx", "ods"].includes(ext)) return "sheet";
  if (["html", "htm"].includes(ext)) return "page";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"].includes(ext)) return "image";
  return "other";
}

interface Row extends WorkspaceFile {
  project: Project;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / 104857.6) / 10} MB`;
}

export default function FilesPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const session = useSessionCredentials();
  const [rows, setRows] = React.useState<Row[]>([]);
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [partial, setPartial] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const [kind, setKind] = React.useState<Kind>("all");
  const [bot, setBot] = React.useState<string>("all");
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState<Row | null>(null);
  const [folder, setFolder] = React.useState("");
  const [content, setContent] = React.useState<WorkspaceFileContent | null>(null);
  const [contentError, setContentError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!session) return;
    let live = true;
    setLoading(true);
    setError(null);
    setPartial(false);
    (async () => {
      const all = (await listProjects(activeSpaceId, session)).filter((p) => p.status !== "archived");
      if (!live) return;
      setProjects(all);
      const results = await Promise.allSettled(all.map((project) => listWorkspaceFiles(activeSpaceId, project.id, session)));
      if (!live) return;
      const next: Row[] = [];
      results.forEach((result, index) => {
        const project = all[index];
        if (result.status === "fulfilled" && project) for (const file of result.value) next.push({ ...file, project });
      });
      next.sort((a, b) => (b.uploaded ?? "").localeCompare(a.uploaded ?? ""));
      setRows(next);
      setPartial(results.some((result) => result.status === "rejected"));
    })()
      .catch(() => {
        if (live) setError("Couldn't load files.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [activeSpaceId, session, retry]);

  React.useEffect(() => {
    if (!selected || !session) return;
    let live = true;
    setContent(null);
    setContentError(null);
    readWorkspaceFile(activeSpaceId, selected.project.id, selected.path, session)
      .then((file) => {
        if (live) setContent(file);
      })
      .catch(() => {
        if (live) setContentError("Couldn't open this file.");
      });
    return () => {
      live = false;
    };
  }, [selected, activeSpaceId, session]);

  const needle = query.trim().toLowerCase();
  const inBot = bot === "all" ? rows : rows.filter((row) => row.project.id === bot);
  const browsingFolders = bot !== "all" && !needle;
  const prefix = folder ? `${folder}/` : "";
  const inFolder = browsingFolders ? inBot.filter((row) => row.path.startsWith(prefix)) : inBot;
  const subfolders = browsingFolders
    ? Array.from(
        inFolder.reduce((acc, row) => {
          const rest = row.path.slice(prefix.length);
          const slash = rest.indexOf("/");
          if (slash > 0) acc.set(rest.slice(0, slash), (acc.get(rest.slice(0, slash)) ?? 0) + 1);
          return acc;
        }, new Map<string, number>())
      ).sort(([a], [b]) => a.localeCompare(b))
    : [];
  const visible = inFolder.filter(
    (row) =>
      (!browsingFolders || !row.path.slice(prefix.length).includes("/")) &&
      (kind === "all" || fileKind(row.path) === kind) &&
      (!needle || row.path.toLowerCase().includes(needle))
  );
  const botsWithFiles = projects.filter((project) => rows.some((row) => row.project.id === project.id));
  const currentBot = projects.find((p) => p.id === bot);
  const uploadBot = currentBot ?? selected?.project ?? botsWithFiles[0] ?? projects[0];
  const folderParts = folder ? folder.split("/") : [];

  function chooseBot(next: string) {
    setBot(next);
    setFolder("");
  }

  return (
    <LivePage className="lc-page">
      <LivePageHeader
        title="Files"
        sub="Everything your bots made or used"
        actions={
          <>
            <LiveChips label="File type" options={KINDS} value={kind} onChange={setKind} />
            {uploadBot ? (
              <Link className="lc-pill-btn" href={botHref(product.slug, uploadBot.id)} title={`Files are uploaded in ${uploadBot.name}'s chat`}>
                <UploadIcon />Upload
              </Link>
            ) : null}
          </>
        }
      />
      <nav className="lc-crumbs" aria-label="Folder">
        <button type="button" className={`lc-chip${bot === "all" ? "" : " lc-chip-white"}`} onClick={() => chooseBot("all")} aria-current={bot === "all" && !folder ? "page" : undefined}>
          All bots
        </button>
        {botsWithFiles.length > 0 ? (
          <>
            <span className="lc-sep" aria-hidden="true">/</span>
            <select aria-label="Bot" value={bot} onChange={(event) => chooseBot(event.target.value)}>
              <option value="all">Choose a bot…</option>
              {botsWithFiles.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </>
        ) : null}
        {currentBot
          ? folderParts.map((part, index) => (
              <React.Fragment key={folderParts.slice(0, index + 1).join("/")}>
                <span className="lc-sep" aria-hidden="true">/</span>
                <button type="button" className="lc-chip lc-chip-white" onClick={() => setFolder(folderParts.slice(0, index + 1).join("/"))} aria-current={index === folderParts.length - 1 ? "page" : undefined}>
                  {part}
                </button>
              </React.Fragment>
            ))
          : null}
        <label className="lc-search lc-end" style={{ minWidth: 220 }}>
          <span className="lc-sr">Search files</span>
          <input type="search" placeholder="Search file names" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </nav>
      {loading ? (
        <p role="status" className="lc-empty">Loading files…</p>
      ) : error ? (
        <div className="lc-alert" role="alert">
          {error}
          <button type="button" className="lc-pill-btn lc-sm" onClick={() => setRetry((value) => value + 1)}>Retry</button>
        </div>
      ) : (
        <>
          {partial ? <p className="lc-card-note">Some bots&apos; folders couldn&apos;t be read, so this list may be incomplete.</p> : null}
          {visible.length === 0 && subfolders.length === 0 ? (
            <p className="lc-empty">
              {rows.length === 0 ? "No files yet. Files your bots create show up here." : "No files match."}
            </p>
          ) : (
            <div className="lc-file-grid" aria-label={currentBot ? `${currentBot.name} files` : "All files"}>
              {subfolders.map(([name, count]) => (
                <button type="button" key={`dir:${name}`} className="lc-file" onClick={() => setFolder(prefix + name)}>
                  <span className="lc-file-thumb" aria-hidden="true">
                    <b style={{ color: "#5F636B" }}>FOLDER</b>
                    <i style={{ background: "#5F636B" }} /><i /><i /><i />
                  </span>
                  <span className="lc-file-foot">
                    {currentBot ? <LiveBotAvatar id={currentBot.id} name={currentBot.name} size={20} /> : null}
                    <span>
                      <strong>{name}</strong>
                      <small>{count} file{count === 1 ? "" : "s"}</small>
                    </span>
                  </span>
                </button>
              ))}
              {visible.map((row) => {
                const k = fileKind(row.path);
                const color = KIND_COLOR[k];
                const name = row.path.split("/").pop() ?? row.path;
                const active = selected?.project.id === row.project.id && selected.path === row.path;
                return (
                  <button
                    type="button"
                    key={`${row.project.id}:${row.path}`}
                    className={`lc-file${active ? " is-active" : ""}`}
                    onClick={() => setSelected(row)}
                    aria-pressed={active}
                  >
                    <span className="lc-file-thumb" aria-hidden="true">
                      <b style={{ color }}>{k === "other" ? "FILE" : k.toUpperCase()}</b>
                      <i style={{ background: color }} /><i /><i /><i />
                    </span>
                    <span className="lc-file-foot">
                      <LiveBotAvatar id={row.project.id} name={row.project.name} size={20} />
                      <span>
                        <strong>{name}</strong>
                        <small>{row.project.name} · {liveTime(row.uploaded)}</small>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <section className="lc-card" aria-label="File details">
            <div className="lc-card-head">
              <strong>{selected ? `${selected.path.split("/").pop() ?? selected.path} · details` : "File details"}</strong>
              <span className="lc-end lc-muted">Earlier versions aren&apos;t kept yet, so there is nothing to restore</span>
            </div>
            {!selected ? (
              <p className="lc-empty">Pick a file to see who made it and what&apos;s inside.</p>
            ) : (
              <>
                <div className="lc-history-row">
                  <LiveBotAvatar id={selected.project.id} name={selected.project.name} size={24} />
                  <span>Saved by {selected.project.name} · {formatSize(selected.size)} · {selected.path}</span>
                  <span className="lc-muted">{liveTime(selected.uploaded)}</span>
                  <Link className="lc-pill-btn lc-sm" href={botHref(product.slug, selected.project.id)}>Open bot</Link>
                </div>
                {contentError ? (
                  <p className="lc-alert" role="alert">{contentError}</p>
                ) : !content ? (
                  <p role="status" className="lc-empty">Opening…</p>
                ) : (
                  <div className="lc-file-preview">
                    <FileViewer file={content} />
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </LivePage>
  );
}

function UploadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M7 10V2.5M3.8 5.6 7 2.4l3.2 3.2M2.5 11.5h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
