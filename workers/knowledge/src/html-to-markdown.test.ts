import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "./html-to-markdown.js";

describe("bounded HTML-to-Markdown conversion", () => {
  it("converts main content, resolves links, and removes executable or unsafe page content", () => {
    const result = htmlToMarkdown(`<!doctype html><html><body><nav>navigation</nav><article>
      <h1>Release notes</h1><p>Read <a href="/docs">the docs</a>.</p>
      <p><a href="javascript:alert(1)">unsafe link</a></p><script>steal()</script>
    </article></body></html>`, "https://example.com/news");
    expect(result).toEqual({
      content: "# Release notes\n\nRead [the docs](https://example.com/docs).\n\nunsafe link",
      truncated: false,
    });
    expect(result.content).not.toMatch(/navigation|steal|javascript:/);
  });

  it("caps Markdown by UTF-8 bytes without splitting a multibyte code point", () => {
    const result = htmlToMarkdown(`<main><p>${"漢字🙂".repeat(100)}</p></main>`, "https://example.com/", 53);
    expect(new TextEncoder().encode(result.content).byteLength).toBeLessThanOrEqual(53);
    expect(result.truncated).toBe(true);
    expect(() => new TextEncoder().encode(result.content)).not.toThrow();
    expect(result.content).not.toMatch(/\uFFFD/);
  });
});
