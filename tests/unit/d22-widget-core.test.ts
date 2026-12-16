import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeHtml,
  randomId,
  renderRowHtml,
  renderTailHtml,
  renderEmptyHtml,
} from "../../apps/widget/src/widget-core";

const WIDGET_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/widget/src");
const widgetSource = (name: string) => readFileSync(join(WIDGET_SRC, name), "utf8");

describe("D22.W9 widget XSS (D22.M5.1 test 4)", () => {
  const payload = `<img src=x onerror=alert(1)>`;

  it("escapes bot replies so an injected image tag stays inert text", () => {
    const html = renderRowHtml({ id: "a_1", role: "assistant", content: payload });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("escapes user messages and the streaming tail the same way", () => {
    expect(renderRowHtml({ id: "u_1", role: "user", content: payload })).not.toContain("<img");
    const tail = renderTailHtml({ runStatus: "streaming", streamingText: payload, errorMsg: "" });
    expect(tail).not.toContain("<img");
    expect(tail).toContain("bot-bubble streaming");
  });

  it("escapes quotes so an attribute cannot be broken out of", () => {
    expect(escapeHtml(`" onmouseover="x`)).toBe("&quot; onmouseover=&quot;x");
    expect(escapeHtml(`'`)).toBe("&#39;");
  });

  it("escapes the error message in the tail", () => {
    const tail = renderTailHtml({ runStatus: "idle", streamingText: "", errorMsg: payload });
    expect(tail).not.toContain("<img");
    expect(tail).toContain('role="alert"');
  });
});

describe("D22.W9 aria-live and incremental rendering", () => {
  it("keeps the typing indicator and the streaming tail out of the announced log (live off)", () => {
    // The element places the tail in a holder with aria-live="off"; the renderer returns only the row markup.
    const src = widgetSource("naelao-chat.ts");
    expect(src).toContain('setAttribute("aria-live", "off")');
    expect(src).toContain('role="log" aria-live="polite" aria-relevant="additions"');
  });

  it("renders only the typing dots while loading and nothing when idle without an error", () => {
    expect(renderTailHtml({ runStatus: "loading", streamingText: "", errorMsg: "" })).toContain("typing-dot");
    expect(renderTailHtml({ runStatus: "idle", streamingText: "", errorMsg: "" })).toBe("");
  });

  it("renders the empty placeholder copy", () => {
    expect(renderEmptyHtml()).toContain("Send a message to start the conversation.");
  });

  it("uses the incremental path: committed rows are appended, not rebuilt on each delta", () => {
    const src = widgetSource("naelao-chat.ts");
    expect(src).toContain('insertAdjacentHTML("beforeend"');
    expect(src).toContain("committedCount");
  });
});

describe("D22.W9 crypto id fallback", () => {
  it("uses the platform CSPRNG when present and returns a 24-hex-digit visitor id", () => {
    const id = randomId("euid_", { getRandomValues: (a) => { a.fill(0xab); return a; } });
    expect(id).toBe("euid_" + "ab".repeat(12));
  });

  it("never falls back to Math.random, with or without crypto", () => {
    const original = Math.random;
    Math.random = () => { throw new Error("Math.random must not be used for ids"); };
    try {
      const a = randomId("euid_", undefined);
      const b = randomId("euid_", undefined);
      expect(a.startsWith("euid_")).toBe(true);
      expect(a).not.toBe(b);
    } finally {
      Math.random = original;
    }
  });

  it("does not use Math.random anywhere in the widget source", () => {
    expect(widgetSource("naelao-chat.ts")).not.toContain("Math.random");
    expect(widgetSource("widget-core.ts")).not.toContain("Math.random");
  });
});
