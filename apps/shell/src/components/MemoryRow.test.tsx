import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
(globalThis as { React?: typeof React }).React = React;
import { MemoryRow } from "./AssistantSidePanels";

const row = (source_chat?: string) => renderToStaticMarkup(<MemoryRow memory={{ key: "shop closes on", category: "shared_fact", value: "Mondays", confidence: 1, ...(source_chat ? { source_chat } : {}) }}
  draft={null} busy={false} onDraft={() => {}} onSave={() => {}} onForget={() => {}} />);

describe("D05.M7.1 memory row", () => {
  it("names the chat a fact was learned in, when it has one", () => {
    expect(row("Suppliers")).toContain("from “Suppliers”");
    expect(row()).not.toContain("from “");
  });
});
