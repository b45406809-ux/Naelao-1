import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const MAX_MARKDOWN_BYTES = 1024 * 1024;

/** Convert a bounded, already-fetched HTML response without executing page content. */
export function htmlToMarkdown(html: string, baseUrl: string, maxBytes = MAX_MARKDOWN_BYTES): { content: string; truncated: boolean } {
  const { document } = parseHTML(html);
  document.querySelectorAll("script,style,noscript,template,svg,iframe,object,embed").forEach((node: Element) => node.remove());
  const base = new URL(baseUrl);
  for (const anchor of document.querySelectorAll("a[href]")) {
    const raw = anchor.getAttribute("href") ?? "";
    try {
      const target = new URL(raw, base);
      if ((target.protocol !== "http:" && target.protocol !== "https:") || target.username || target.password) throw new Error("unsafe link");
      anchor.setAttribute("href", target.href);
    } catch {
      anchor.replaceWith(document.createTextNode(anchor.textContent ?? ""));
    }
  }
  for (const image of document.querySelectorAll("img[src]")) {
    const raw = image.getAttribute("src") ?? "";
    try {
      const target = new URL(raw, base);
      if ((target.protocol !== "http:" && target.protocol !== "https:") || target.username || target.password) throw new Error("unsafe image");
      image.setAttribute("src", target.href);
    } catch {
      image.replaceWith(document.createTextNode(image.getAttribute("alt") ?? ""));
    }
  }
  const main = document.querySelector("main,article") ?? document.body;
  const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" }).turndown(main ?? document.documentElement)
    .replace(/\n{3,}/g, "\n\n").trim();
  const bytes = new TextEncoder().encode(markdown);
  if (bytes.byteLength <= maxBytes) return { content: markdown, truncated: false };
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { content: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}
