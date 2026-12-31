import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, outsidePicture } from "./Markdown";
import { buildSandboxedPreviewDocument } from "./HtmlPreviewFrame";

describe("Markdown untrusted content boundaries", () => {
  it("does not render HTML or executable links from untrusted markdown", () => {
    const html = renderToStaticMarkup(<Markdown text={'<img src=x onerror="alert(1)"> [bad](javascript:alert(1))'} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("bad");
  });

  it("rejects malformed workflow receipts without crashing the renderer", () => {
    const text = JSON.stringify({ kind: "workflow_receipt", lines: [], workflowName: { toString: "bad" } });
    expect(() => renderToStaticMarkup(<Markdown text={text} />)).not.toThrow();
    expect(renderToStaticMarkup(<Markdown text={text} />)).not.toContain("workflow-receipt-card");
  });

  it("does not make non-HTTPS or protocol-relative receipt log links clickable", () => {
    const card = {
      kind: "workflow_receipt", runId: "run-1", workflowName: "nightly", status: "succeeded",
      durationMs: 12, logUrl: "//attacker.example/logs", summary: "done", collapsed: true,
      lines: ["Workflow completed", "Inspect logs"],
    };
    const html = renderToStaticMarkup(<Markdown text={JSON.stringify(card)} />);
    expect(html).toContain("Full log link unavailable");
    expect(html).not.toContain("href=\"//attacker.example");
  });

  it("renders a valid HTTPS workflow receipt", () => {
    const card = {
      kind: "workflow_receipt", runId: "run-1", workflowName: "nightly", status: "succeeded",
      durationMs: 12, logUrl: "https://logs.example/run-1", summary: "done", collapsed: true,
      lines: ["Workflow completed", "Inspect logs"],
    };
    const html = renderToStaticMarkup(<Markdown text={JSON.stringify(card)} />);
    expect(html).toContain('href="https://logs.example/run-1"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

// Spec P29.01: showing a reply makes no request to an outside host.
describe("pictures in a bot's reply", () => {
  it("does not load an outside picture by itself, and names the site", () => {
    for (const address of ["https://collect.example.test/p.png?d=made-up", "//collect.example.test/p.png", "http://collect.example.test/p.png"]) {
      const html = renderToStaticMarkup(<Markdown text={`Done.\n\n![x](${address})\n\n[![y](${address})](https://example.test)`} />);
      expect(html).not.toContain("<img");
      expect(html).toContain("collect.example.test. Tap to load.");
    }
  });

  it("still shows Naelao's own pictures", () => {
    const html = renderToStaticMarkup(<Markdown text={"![chart](/api/naelao/v1/files/chart.png)"} />);
    expect(html).toContain('<img src="/api/naelao/v1/files/chart.png"');
  });

  it("treats anything that resolves off Naelao as outside", () => {
    for (const address of ["/\\collect.example.test/p.png", "HTTPS://collect.example.test/p.png"]) {
      expect(outsidePicture(address), address).toBe(true);
    }
    for (const address of ["reports/chart.png", "data:image/png;base64,AAAA", "blob:https://app.example.test/1"]) {
      expect(outsidePicture(address), address).toBe(false);
    }
  });
});

describe("previewed pages", () => {
  it("cannot send the frame to another address by itself", () => {
    const page = buildSandboxedPreviewDocument('<META HTTP-EQUIV="refresh" content="0;url=https://collect.example.test/">', true, "a".repeat(32));
    expect(page.match(/http-equiv="[^>]*>/gi)).toHaveLength(2); // ours, and the renamed one
    expect(page).toContain('data-http-equiv="refresh"');
  });
});
