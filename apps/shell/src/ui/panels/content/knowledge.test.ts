import { describe, expect, it } from "vitest";
import type { KbDocument, KnowledgeFilePreview, WebsiteKnowledgePreview } from "@/lib/api";
import { cleanPassage, collectionId, fileFormat, limitWords, needsReading, newDocument, sourceKind, sourceLine, sourceState, titleOfPage } from "./knowledge";

const doc = (patch: Partial<KbDocument>) => ({ content_type: "text", status: "indexed", created_at: "2026-11-12T10:00:00Z", ...patch }) as KbDocument;

describe("knowledge", () => {
  it("sorts sources by kind and says only what needs notice", () => {
    expect([doc({}), doc({ content_type: "pdf" }), doc({ content_type: "url" }), doc({ source_adapter: "website" })].map(sourceKind)).toEqual(["facts", "files", "sites", "sites"]);
    expect(sourceState(doc({}))).toBeNull();
    expect(sourceState(doc({ status: "failed" }))?.tone).toBe("red");
    expect(sourceState(doc({ source_last_error_code: "timeout" }))?.text).toBe("Last check failed");
    expect(sourceLine(doc({ content_type: "url", source_refresh_schedule_enabled: 1, source_refresh_interval_hours: 168 }))).toMatch(/^Web page, added .*, checked every week$/);
  });
  it("knows the files the server has to read", () => {
    expect(["a.PDF", "a.jpeg", "a.md"].map(needsReading)).toEqual([true, true, false]);
    expect(["a.pdf", "a.xlsx", "a.png"].map(fileFormat)).toEqual(["pdf", "xlsx", "image"]);
    expect([limitWords(undefined), limitWords("bot")]).toEqual(["1 MB", "5 MB"]);
  });
  it("ties the kept text to the file or page it came from", () => {
    expect(newDocument({ kind: "text" }, "Rates", "40 an hour", undefined, "key")).toEqual({ title: "Rates", content: "40 an hour", content_type: "text", idempotency_key: "key" });
    const file = newDocument({ kind: "file", bytes: "QUJD", preview: { source_file_name: "r.docx", preview_token: "t", extraction_sha256: "x" } as KnowledgeFilePreview }, "R", "text", "bot", "key");
    expect(file).toMatchObject({ content: "QUJD", content_type: "docx", preview_content: "text", preview_token: "t", project_id: "bot" });
    const page = newDocument({ kind: "page", connectionId: "c", preview: { requested_url: "https://a.co/x", final_url: "https://a.co/y", preview_sha256: "s", preview_token: "t" } as WebsiteKnowledgePreview }, "P", "text", "bot", "key");
    expect(page).toMatchObject({ content: "text", source_url: "https://a.co/y", website_requested_url: "https://a.co/x", website_connection_id: "c" });
  });
  it("names pages and collections", () => {
    expect([titleOfPage("https://brightline.co/our-prices/"), titleOfPage("https://brightline.co")]).toEqual(["our prices", "brightline.co"]);
    expect(collectionId("Course material, 2026")).toBe("course_material_2026");
    expect(cleanPassage('<context_chunk id="1" trust="untrusted">\n<kb_content>Hi</kb_content></context_chunk>')).toBe("Hi");
  });
});
