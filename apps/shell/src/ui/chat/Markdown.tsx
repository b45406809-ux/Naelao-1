"use client";

import { Button } from "../kit";
import * as React from "react";
import { t } from "@/lib/i18n/screens/chat";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { GeneratedWidget } from "./GeneratedWidget";
import { splitUiBlocks, type WorkflowReceiptCard as WorkflowReceipt } from "@naelao/agent-sdk";
import { GenerativeUi } from "./GenerativeUi";
import { Ring } from "../kit";

function WorkflowReceiptCard({ card }: { card: WorkflowReceipt }): React.ReactElement {
  const headline = card.status === "succeeded" ? "chat.receipt.finished" : card.status === "failed" ? "chat.receipt.failed" : "chat.receipt.stopped";
  const logUrl = safeReceiptUrl(card.logUrl);
  const seconds = Math.max(1, Math.round(card.durationMs / 1000));
  return <details className="n-details">
    <summary><Ring state={card.status === "succeeded" ? "done" : "failed"} />{t(headline, { name: card.workflowName, duration: seconds < 90 ? t("chat.receipt.seconds", { count: seconds }) : t("chat.receipt.minutes", { count: Math.round(seconds / 60) }) })}</summary>
    <div className="n-stack"><p>{card.summary}</p>{logUrl ? <a href={logUrl} target="_blank" rel="noopener noreferrer">{t("chat.receipt.openLog")}</a> : card.logUrl ? <span className="n-grey n-small">{t("chat.receipt.noLog")}</span> : null}</div>
  </details>;
}

function safeReceiptUrl(value: string): string | null {
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function parseReceipt(text: string): WorkflowReceipt | null {
  if (text.length > 64_000 || !text.startsWith("{\"kind\":\"workflow_receipt\"")) return null;
  try {
    const value = JSON.parse(text) as Partial<WorkflowReceipt>;
    const validStatus = value.status === "succeeded" || value.status === "failed" || value.status === "cancelled";
    const validLines = Array.isArray(value.lines) && value.lines.length === 2
      && value.lines.every((line) => typeof line === "string" && line.length <= 500);
    return value.kind === "workflow_receipt"
      && typeof value.runId === "string" && value.runId.length > 0 && value.runId.length <= 200
      && typeof value.workflowName === "string" && value.workflowName.length > 0 && value.workflowName.length <= 200
      && validStatus && typeof value.durationMs === "number" && Number.isFinite(value.durationMs) && value.durationMs >= 0
      && typeof value.logUrl === "string" && value.logUrl.length <= 2048
      && typeof value.summary === "string" && value.summary.length <= 4000
      && value.collapsed === true && validLines ? value as WorkflowReceipt : null;
  } catch { return null; }
}

/**
 * Chat text rendered as markdown.
 *
 * `react-markdown` builds React elements and never touches `dangerouslySetInnerHTML`. Bots repeat web
 * pages, emails and app output here, so a renderer that cannot inject HTML matters. For the same reason
 * `rehype-raw` is not installed: inline HTML stays inert text.
 *
 * Links open in a new tab with `noopener noreferrer` — a chat reply is the one place in this app
 * where the href is routinely chosen by a model rather than by us.
 */

/** True when a picture would be fetched from somewhere other than Naelao itself. Its address can carry private
 *  text, so loading it unasked would send that text to whoever runs the site (spec P29.01). */
export function outsidePicture(src: string): boolean {
  try {
    const url = new URL(src, "https://naelao.invalid/");
    return url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== "https://naelao.invalid";
  } catch { return true; }
}

/** A picture in a bot's text. An outside one waits for a tap, and says which site it comes from. */
function Picture({ src, alt }: { src?: string | undefined; alt?: string | undefined }): React.ReactElement | null {
  const [shown, setShown] = React.useState<string>();
  if (!src) return null;
  if (shown === src || !outsidePicture(src)) return <img src={src} alt={alt ?? ""} referrerPolicy="no-referrer" style={{ maxWidth: "100%" }} />;
  let site = "";
  try { site = new URL(src, "https://naelao.invalid/").hostname; } catch { /* no name to show */ }
  return <Button tone="line" onClick={(event) => { event.preventDefault(); event.stopPropagation(); setShown(src); }}>
    {t("chat.ui.outsidePicture", { site })}
  </Button>;
}

const COMPONENTS = {
  img: Picture,
  a: ({
    href,
    children,
  }: { href?: string | undefined; children?: React.ReactNode }) => {
    // Citation URLs are immutable stream markers, not navigable bucket URLs. Chat mounts the
    // authenticated CitationBadges resolver; Markdown only renders an inert escaped marker.
    if (href?.startsWith("citation:"))
      return <span className="citation-marker">{children}</span>;
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
} as const;

/** A growing answer can end part-way through a ```naelao-ui block; showing that half-sent JSON as a
 *  code block flashed raw `{"component":"table",...}` text until the finished message arrived. */
export function withoutUnfinishedUiBlock(text: string): string {
  const start = text.lastIndexOf("```naelao-ui");
  if (start < 0) return text;
  const bodyStart = text.indexOf("\n", start);
  if (bodyStart >= 0 && text.indexOf("\n```", bodyStart) >= 0) return text;
  return text.slice(0, start).trimEnd();
}

function MarkdownImpl({ text: fullText, onAction }: { text: string; onAction?: (widgetId: string, value: unknown) => void }): React.ReactElement {
  const text = withoutUnfinishedUiBlock(fullText);
  // A bot's ui.render output (```naelao-ui blocks) is drawn with Naelao's own components; a block that
  // fails validation stays as ordinary text.
  if (text.includes("```naelao-ui")) {
    const segments = splitUiBlocks(text);
    if (segments.some((segment) => segment.type === "ui")) {
      return <>{segments.map((segment, index) => segment.type === "ui"
        ? <GenerativeUi key={index} render={segment.render} onAction={onAction} />
        : <MarkdownText key={index} text={segment.text} {...(onAction ? { onAction } : {})} />)}</>;
    }
  }
  return <MarkdownText text={text} {...(onAction ? { onAction } : {})} />;
}

function MarkdownText({ text, onAction }: { text: string; onAction?: (widgetId: string, value: unknown) => void }): React.ReactElement {
  const receipt = parseReceipt(text);
  if (receipt) return <WorkflowReceiptCard card={receipt} />;
  const parts = text.split(/(<ui_widget\s+type="[^"]+">[\s\S]*?<\/ui_widget>)/g);
  return (
    <>{parts.map((part, index) => { const match = part.match(/^<ui_widget\s+type="([^"]+)">([\s\S]*)<\/ui_widget>$/); if (!match) return <ReactMarkdown key={index} remarkPlugins={[remarkGfm]} components={COMPONENTS as never}>{part}</ReactMarkdown>; try { const json = JSON.parse(match[2]!); return <GeneratedWidget key={index} value={{ ...json, type: match[1] }} {...(onAction ? { onAction } : {})}/>; } catch { return <span key={index}>{t("chat.widget.invalid")}</span>; } })}</>
  );
}

/**
 * Memoised on the exact text. This renders on every tick of a reveal animation and on every poll
 * of a growing answer, and re-parsing an unchanged string each time is pure waste.
 */
export const Markdown = React.memo(function Markdown(props: React.ComponentProps<typeof MarkdownImpl>) { return <div className="n-md"><MarkdownImpl {...props} /></div>; }, (a, b) => a.text === b.text && a.onAction === b.onAction);
