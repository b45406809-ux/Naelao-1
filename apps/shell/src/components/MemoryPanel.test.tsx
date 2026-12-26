import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { filterMemory, MemoryRow } from "./AssistantSidePanels";

const fact = { id: "f1", key: "shop opens", category: "shared_fact", value: "9am", confidence: 1, editable: true, deletable: true };
const readOnly = { key: "owner likes", category: "shared_fact", value: "tea", confidence: 1 };
const row = (memory: typeof readOnly, draft: string | null = null) => renderToStaticMarkup(
  <MemoryRow memory={memory} draft={draft} busy={false} onDraft={() => {}} onSave={() => {}} onForget={() => {}} />);

describe("memory panel", () => {
  it("searches by key and value", () => {
    expect(filterMemory([fact, readOnly], " TEA ")).toEqual([readOnly]);
    expect(filterMemory([fact, readOnly], "shop")).toEqual([fact]);
    expect(filterMemory([fact, readOnly], "")).toHaveLength(2);
  });

  it("offers edit and forget only on a memory the person may change", () => {
    expect(row(fact)).toContain('aria-label="Edit shop opens"');
    expect(row(fact)).toContain('aria-label="Forget shop opens"');
    expect(row(readOnly)).not.toContain("<button");
    expect(row(fact, "10am")).toContain('aria-label="New value for shop opens"');
  });
});
