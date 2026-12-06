"use client";

// Files (Live plan LPFiles / MFiles, docs/research/live-plan-ui-plan.md): every bot's project
// workspace files in one place. Read-only: lists come from each project's workspace file API and
// a selected file opens in the shared FileViewer. Version history and restore from the board are
// not shown because the workspace API has no version list yet.

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listProjects, listWorkspaceFiles, readWorkspaceFile, type Project, type WorkspaceFile, type WorkspaceFileContent } from "@/lib/api";
import { botHref } from "@/lib/bot-routes";
import { FileViewer } from "@/components/FileViewer";
import { LiveBotAvatar, LiveCard, LiveChips, LivePage, LivePageHeader, LivePill, LiveSearch, liveTime } from "@/components/live/LivePage";

type Kind = "all" | "doc" | "sheet" | "page" | "image";
const KINDS: ReadonlyArray<{ key: Kind; label: string }> = [
  { key: "all", label: "All" },
  { key: "doc", label: "Docs" },
  { key: "sheet", label: "Sheets" },
  { key: "page", label: "Pages" },
  { key: "image", label: "Images" },
];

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
  const visible = rows.filter(
    (row) =>
      (kind === "all" || fileKind(row.path) === kind) &&
      (bot === "all" || row.project.id === bot) &&
      (!needle || row.path.toLowerCase().includes(needle))
  );
  const botsWithFiles = projects.filter((project) => rows.some((row) => row.project.id === project.id));

  return (
    <LivePage className="lp-files-page">
      <LivePageHeader
        title="Files"
        sub="Everything your bots made, in each bot's own folder"
        actions={<LiveChips label="File type" options={KINDS} value={kind} onChange={setKind} />}
      />
      <div className="lp-toolbar">
        <LiveSearch label="Search files" placeholder="Search file names" value={query} onChange={setQuery} />
        {botsWithFiles.length > 1 ? (
          <LiveChips
            label="Bot"
            value={bot}
            onChange={setBot}
            options={[{ key: "all", label: "All bots" }, ...botsWithFiles.map((project) => ({ key: project.id, label: project.name }))]}
          />
        ) : null}
      </div>
      {loading ? (
        <p role="status" className="lp-note">Loading files…</p>
      ) : error ? (
        <div className="lp-alert" role="alert">
          {error}
          <button type="button" className="lp-btn lp-btn-sm" onClick={() => setRetry((value) => value + 1)}>Retry</button>
        </div>
      ) : (
        <div className="lp-grid lp-grid-main">
          <LiveCard
            title={bot === "all" ? "All files" : projects.find((p) => p.id === bot)?.name}
            sub={partial ? "Some bots' folders couldn't be read" : `${visible.length} file${visible.length === 1 ? "" : "s"}`}
          >
            {visible.length === 0 ? (
              <p className="lp-empty">
                {rows.length === 0 ? "No files yet. Files your bots create show up here." : "No files match."}
              </p>
            ) : (
              <div className="lp-list">
                {visible.map((row) => {
                  const k = fileKind(row.path);
                  const name = row.path.split("/").pop() ?? row.path;
                  return (
                    <button
                      type="button"
                      key={`${row.project.id}:${row.path}`}
                      className={`lp-row${selected?.project.id === row.project.id && selected.path === row.path ? " is-active" : ""}`}
                      onClick={() => setSelected(row)}
                    >
                      <LivePill>{k === "other" ? "FILE" : k.toUpperCase()}</LivePill>
                      <LiveBotAvatar id={row.project.id} name={row.project.name} size={24} />
                      <span className="lp-row-text">
                        <strong>{name}</strong>
                        <span>
                          {row.project.name} · {formatSize(row.size)}
                          {row.path.includes("/") ? ` · ${row.path.slice(0, row.path.lastIndexOf("/"))}` : ""}
                        </span>
                      </span>
                      <span className="lp-row-time">{liveTime(row.uploaded)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </LiveCard>
          <LiveCard
            title={selected ? (selected.path.split("/").pop() ?? selected.path) : "Preview"}
            sub={selected ? `${selected.project.name} · ${liveTime(selected.uploaded)}` : "Pick a file to see it here"}
            action={
              selected ? (
                <Link className="lp-link" href={botHref(product.slug, selected.project.id)}>
                  Open bot →
                </Link>
              ) : null
            }
          >
            {!selected ? null : contentError ? (
              <p className="lp-alert" role="alert">{contentError}</p>
            ) : !content ? (
              <p role="status" className="lp-note">Opening…</p>
            ) : (
              <div className="lp-file-preview">
                <FileViewer file={content} />
              </div>
            )}
          </LiveCard>
        </div>
      )}
    </LivePage>
  );
}
