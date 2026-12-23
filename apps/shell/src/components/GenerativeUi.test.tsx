import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { uiBlock, type UiRender } from "@naelao/agent-sdk";
import { Markdown } from "./Markdown";
import { diffLines, GenerativeUi } from "./GenerativeUi";

const renders: UiRender[] = [
  { component: "table", props: { title: "Stock", columns: ["Item", "Qty"], rows: [["Pens", 3], ["Ink", null]] } },
  { component: "chart", props: { kind: "bar", labels: ["Mon", "Tue"], series: [{ name: "Leads", values: [2, 5] }] } },
  { component: "chart", props: { kind: "pie", labels: ["A", "B"], series: [{ name: "Share", values: [1, 3] }] } },
  { component: "form", props: { title: "Book", fields: [{ name: "when", label: "When", type: "select", options: ["Mon", "Tue"] }, { name: "ok", label: "Confirm", type: "checkbox" }] } },
  { component: "progress", props: { items: [{ label: "Draft", status: "done" }, { label: "Send", status: "todo" }] } },
  { component: "diff", props: { path: "a.txt", before: "one\ntwo", after: "one\nthree" } },
  { component: "file", props: { name: "report.pdf", url: "https://example.com/r.pdf", size: 2048 } },
  { component: "metrics", props: { items: [{ label: "Revenue", value: "$1,200", delta: "+8%" }] } },
  { component: "image", props: { path: "images/cat.png", alt: "a cat" } },
];

describe("generative UI in chat", () => {
  it("renders every whitelisted component", () => {
    for (const render of renders) expect(renderToStaticMarkup(<GenerativeUi render={render} />)).toContain(`gen-ui-${render.component}`);
  });

  it("draws naelao-ui blocks inside a message and keeps the surrounding text", () => {
    const html = renderToStaticMarkup(<Markdown text={`Here is **today**.\n\n${uiBlock(renders[0]!)}\n\nDone.`} />);
    expect(html).toContain("<strong>today</strong>");
    expect(html).toContain("gen-ui-table");
    expect(html).toContain("Pens");
    expect(html).toContain("Done.");
    expect(html).not.toContain("naelao-ui");
  });

  it("leaves an invalid block as inert text", () => {
    const html = renderToStaticMarkup(<Markdown text={'```naelao-ui\n{"component":"html","props":{"html":"<script>x</script>"}}\n```'} />);
    expect(html).not.toContain("gen-ui");
    expect(html).not.toContain("<script>");
  });

  it("drops unsafe file links", () => {
    const html = renderToStaticMarkup(<GenerativeUi render={{ component: "file", props: { name: "x", url: "//evil.example/x" } }} />);
    expect(html).not.toContain("evil.example");
  });

  it("diffs lines", () => {
    expect(diffLines("a\nb\nc", "a\nc\nd")).toEqual([{ kind: " ", text: "a" }, { kind: "-", text: "b" }, { kind: " ", text: "c" }, { kind: "+", text: "d" }]);
  });

  it("hides a ui block that has not finished arriving", () => {
    const html = renderToStaticMarkup(<Markdown text={'Done.\n\n```naelao-ui\n{"component":"table","props":{"columns":["a"],"rows":[["x'} />);
    expect(html).toContain("Done.");
    expect(html).not.toContain("component");
  });
});
