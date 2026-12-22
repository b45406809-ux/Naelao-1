"use client";

import { HtmlPreviewFrame } from "@/components/HtmlPreviewFrame";
import { Markdown } from "@/components/Markdown";
import { WorkspaceTimeline } from "@/components/WorkspaceTimeline";
import {
  type WorkspaceFile,
  type WorkspaceFileContent,
  listWorkspaceFiles,
  readWorkspaceFile,
} from "@/lib/api";
/**
 * The one-bot chat's main card (LPChat "Brief"): the newest file this bot wrote, rendered as a
 * document. Replaces the legacy CanvasContainer file browser inside the Live canvas. Extension
 * canvases stay reachable from the "Web preview" tab.
 */
import * as React from "react";
import "@/app/live-brief.css";

type Creds = Parameters<typeof listWorkspaceFiles>[2];

const POLL_MS = 5000;
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

function extension(path: string): string {
  return path.split(".").pop()?.toLowerCase() ?? "";
}

function fileName(path: string): string {
  return path.split("/").pop() ?? path;
}

function shortDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Newest first; hidden and internal files never become the brief. */
export function briefCandidates(files: WorkspaceFile[]): WorkspaceFile[] {
  return files
    .filter(
      (file) => !file.path.split("/").some((part) => part.startsWith("."))
    )
    .sort(
      (a, b) => new Date(b.uploaded).getTime() - new Date(a.uploaded).getTime()
    );
}

function decodeText(file: WorkspaceFileContent): string | null {
  if (typeof file.content !== "string") return null;
  if (file.encoding !== "base64") return file.content;
  try {
    const bytes = Uint8Array.from(atob(file.content), (char) =>
      char.charCodeAt(0)
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function BriefBody({ file }: { file: WorkspaceFileContent }) {
  const ext = extension(file.path);
  if (file.too_large)
    return (
      <p className="lpb-note">
        This file is too large to preview. Download it to open it.
      </p>
    );
  const imageType = IMAGE_TYPES[ext];
  if (imageType && file.content) {
    const src =
      file.encoding === "base64"
        ? `data:${imageType};base64,${file.content}`
        : `data:${imageType};utf8,${encodeURIComponent(file.content)}`;
    return <img className="lpb-image" src={src} alt={fileName(file.path)} />;
  }
  const text = decodeText(file);
  if (text === null)
    return (
      <p className="lpb-note">
        This file can’t be previewed. Download it to open it.
      </p>
    );
  if (ext === "html" || ext === "htm")
    return (
      <HtmlPreviewFrame html={text} title={fileName(file.path)} height={520} />
    );
  if (ext === "md" || ext === "markdown" || ext === "txt" || ext === "")
    return (
      <div className="lpb-doc">
        <Markdown text={text} />
      </div>
    );
  return <pre className="lpb-code">{text}</pre>;
}

function download(file: WorkspaceFileContent) {
  if (typeof file.content !== "string") return;
  const blob =
    file.encoding === "base64"
      ? new Blob(
          [Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0))],
          { type: file.content_type ?? "application/octet-stream" }
        )
      : new Blob([file.content], { type: file.content_type ?? "text/plain" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName(file.path);
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LiveBriefCard({
  spaceId,
  projectId,
  botName,
  creds,
}: { spaceId: string; projectId: string; botName: string; creds: Creds }) {
  const [files, setFiles] = React.useState<WorkspaceFile[] | null>(null);
  const [listError, setListError] = React.useState(false);
  const [picked, setPicked] = React.useState<string | null>(null);
  const [content, setContent] = React.useState<WorkspaceFileContent | null>(
    null
  );
  const [readError, setReadError] = React.useState(false);
  const [history, setHistory] = React.useState(false);
  const credsRef = React.useRef(creds);
  credsRef.current = creds;

  const loadList = React.useCallback(async () => {
    try {
      setFiles(
        briefCandidates(
          await listWorkspaceFiles(spaceId, projectId, credsRef.current)
        )
      );
      setListError(false);
    } catch {
      setListError(true);
    }
  }, [spaceId, projectId]);

  React.useEffect(() => {
    setFiles(null);
    setPicked(null);
    setContent(null);
    void loadList();
    const timer = window.setInterval(() => void loadList(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [loadList]);

  const current =
    files?.find((file) => file.path === picked) ?? files?.[0] ?? null;
  const currentPath = current?.path ?? "";
  const currentVersion = current?.uploaded ?? "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: currentVersion reloads the file when the bot rewrites it.
  React.useEffect(() => {
    if (!currentPath) return;
    let live = true;
    setReadError(false);
    readWorkspaceFile(spaceId, projectId, currentPath, credsRef.current)
      .then((next) => {
        if (live) setContent(next);
      })
      .catch(() => {
        if (live) setReadError(true);
      });
    return () => {
      live = false;
    };
  }, [spaceId, projectId, currentPath, currentVersion]);

  if (listError && files === null) {
    return (
      <output className="lpb lpb-empty">
        <strong>Couldn’t load {botName}’s files.</strong>
        <span>Check your connection, then try again.</span>
        <button
          type="button"
          className="lpb-chip"
          onClick={() => void loadList()}
        >
          Try again
        </button>
      </output>
    );
  }
  if (files === null)
    return (
      <output className="lpb lpb-empty">
        <span>Loading…</span>
      </output>
    );
  if (!current) {
    return (
      <div className="lpb lpb-empty">
        <strong>Nothing here yet</strong>
        <span>
          When {botName} writes a brief, report or file, the newest one opens
          here.
        </span>
      </div>
    );
  }

  const shown = content && content.path === current.path ? content : null;
  return (
    <div className="lpb">
      <div className="lpb-head">
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
          <g
            fill="none"
            stroke="var(--cv-hex, #17181c)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4.5 2.5h6l3 3v10h-9z" />
            <path d="M10.5 2.5v3h3M6.5 9h5M6.5 12h5" />
          </g>
        </svg>
        {files.length > 1 ? (
          <select
            className="lpb-pick"
            aria-label="Choose a file"
            value={current.path}
            onChange={(event) => setPicked(event.target.value)}
          >
            {files.map((file) => (
              <option key={file.path} value={file.path}>
                {fileName(file.path)} · {shortDate(file.uploaded)}
              </option>
            ))}
          </select>
        ) : (
          <span className="lpb-title">
            {fileName(current.path)} · {shortDate(current.uploaded)}
          </span>
        )}
        <span className="lpb-actions">
          <button
            type="button"
            className="lpb-chip"
            aria-expanded={history}
            onClick={() => setHistory((open) => !open)}
          >
            History
          </button>
          <button
            type="button"
            className="lpb-chip"
            disabled={!shown?.content}
            onClick={() => shown && download(shown)}
          >
            Download
          </button>
        </span>
      </div>
      <div className="lpb-body">
        {history ? (
          <WorkspaceTimeline
            key={current.path}
            spaceId={spaceId}
            projectId={projectId}
            path={current.path}
            session={creds}
          />
        ) : null}
        {readError ? (
          <p className="lpb-note">
            Couldn’t open this file. It may have just changed; it will reload
            shortly.
          </p>
        ) : shown ? (
          <BriefBody file={shown} />
        ) : (
          <p className="lpb-note">Opening…</p>
        )}
      </div>
    </div>
  );
}
