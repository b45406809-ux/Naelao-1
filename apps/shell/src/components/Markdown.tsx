"use client";

import * as React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { GeneratedWidget } from "@/components/widgets/GeneratedWidget";
import { splitUiBlocks, type WorkflowReceiptCard as WorkflowReceipt } from "@naelao/agent-sdk";
import { GenerativeUi } from "@/components/GenerativeUi";

function WorkflowReceiptCard({ card }: { card: WorkflowReceipt }): React.ReactElement {
  const status = card.status === "succeeded" ? "🟢 Succeeded" : card.status === "failed" ? "🔴 Failed" : "🟡 Cancelled";
  const logUrl = safeReceiptUrl(card.logUrl);
  return <details className="workflow-receipt-card">
    <summary>⏰ Workflow Completed: {card.workflowName} | Status: {status} | Duration: {card.durationMs}ms | <span>Inspect Full Logs</span></summary>
    <div><p>{card.summary}</p>{logUrl ? <a href={logUrl} target="_blank" rel="noopener noreferrer">Open full logs</a> : <span>Full log link unavailable</span>}<code>{card.runId}</code></div>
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
 * Until now every bubble rendered its content as a raw React text child, so an assistant reply
 * arrived with its `**bold**`, `- bullets` and ``` fences intact as literal characters — while
 * `packages/ui/src/styles.css` had been carrying finished styles for `.bubble p/ul/strong/em/
 * pre/code` the whole time with nothing ever emitting those elements.
 *
 * `react-markdown` rather than `marked`/`showdown` for one reason that matters here: it builds
 * React elements and never touches `dangerouslySetInnerHTML`. An agent in this product renders
 * web-fetched pages, customer emails and connector output into these bubbles — content this
 * platform explicitly treats as untrusted everywhere else — so a renderer that cannot inject HTML
 * at all is worth more than the bundle it costs. For the same reason `rehype-raw` is deliberately
 * NOT installed: inline HTML in markdown stays inert text.
 *
 * Links open in a new tab with `noopener noreferrer` — a chat reply is the one place in this app
 * where the href is routinely chosen by a model rather than by us.
 */

const COMPONENTS = {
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
    <>{parts.map((part, index) => { const match = part.match(/^<ui_widget\s+type="([^"]+)">([\s\S]*)<\/ui_widget>$/); if (!match) return <ReactMarkdown key={index} remarkPlugins={[remarkGfm]} components={COMPONENTS as never}>{part}</ReactMarkdown>; try { const json = JSON.parse(match[2]!); return <GeneratedWidget key={index} value={{ ...json, type: match[1] }} {...(onAction ? { onAction } : {})}/>; } catch { return <span key={index}>Invalid widget</span>; } })}</>
  );
}

/**
 * Memoised on the exact text. This renders on every tick of a reveal animation and on every poll
 * of a growing answer, and re-parsing an unchanged string each time is pure waste.
 */
export const Markdown = React.memo(MarkdownImpl, (a, b) => a.text === b.text && a.onAction === b.onAction);
