import { describe, expect, it } from "vitest";
import { repliedAfter, visitorTokenKey, nextFocusIndex, reconnectDelayMs, renderRowHtml, widgetDir } from "./widget-core";

describe("D22.W9 focus trap while the panel is open (D22.M5.1)", () => {
  it("moves forward through the focusable controls and wraps to the first", () => {
    expect(nextFocusIndex(0, 3, false)).toBe(1);
    expect(nextFocusIndex(1, 3, false)).toBe(2);
    expect(nextFocusIndex(2, 3, false)).toBe(0);
  });

  it("moves backward and wraps to the last control on Shift+Tab", () => {
    expect(nextFocusIndex(0, 3, true)).toBe(2);
    expect(nextFocusIndex(2, 3, true)).toBe(1);
  });

  it("puts focus on the first control when focus is outside the panel (index -1)", () => {
    expect(nextFocusIndex(-1, 3, false)).toBe(0);
    expect(nextFocusIndex(-1, 3, true)).toBe(2);
  });

  it("returns -1 when there is nothing to focus", () => {
    expect(nextFocusIndex(0, 0, false)).toBe(-1);
  });
});

describe("D22.W9 reconnect backoff", () => {
  it("grows the delay per attempt and caps it", () => {
    expect(reconnectDelayMs(0)).toBe(500);
    expect(reconnectDelayMs(1)).toBe(1000);
    expect(reconnectDelayMs(2)).toBe(2000);
    expect(reconnectDelayMs(20)).toBe(8000);
  });

  it("never returns a negative or non-finite delay for a bad attempt number", () => {
    expect(reconnectDelayMs(-3)).toBe(500);
    expect(Number.isFinite(reconnectDelayMs(Number.NaN))).toBe(true);
  });
});

describe("D22.W9 per-site end-user id", () => {
  it("scopes the stored visitor id to the space so two embedded sites do not share one", () => {
    expect(visitorTokenKey("spc_alpha")).toBe("naelao_euid:spc_alpha");
    expect(visitorTokenKey("spc_beta")).not.toBe(visitorTokenKey("spc_alpha"));
  });

  it("keeps only safe characters from the space id and falls back when it is empty", () => {
    expect(visitorTokenKey('spc"><script>')).toBe("naelao_euid:spcscript");
    expect(visitorTokenKey("")).toBe("naelao_euid:default");
  });
});

describe("D22.W9 RTL", () => {
  it("lets the browser pick the direction from the text, so Arabic replies read right to left", () => {
    expect(renderRowHtml({ id: "a_1", role: "assistant", content: "مرحبا" })).toContain('dir="auto"');
    expect(renderRowHtml({ id: "u_1", role: "user", content: "مرحبا" })).toContain('dir="auto"');
  });

  it("follows the host document direction when it is set and defaults to auto", () => {
    expect(widgetDir("rtl")).toBe("rtl");
    expect(widgetDir("ltr")).toBe("ltr");
    expect(widgetDir(undefined)).toBe("auto");
    expect(widgetDir("sideways")).toBe("auto");
  });
});

describe("D22.W9 wiring in the element", () => {
  it("the element imports and uses the focus, reconnect, id and direction helpers", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "naelao-chat.ts"), "utf8");
    for (const name of ["nextFocusIndex", "reconnectDelayMs", "visitorTokenKey", "widgetDir"]) {
      expect(src, name).toContain(name);
    }
  });
});

describe("D12.M8 the typing dots end with the reply", () => {
  const log = [{ id: "old", role: "assistant" }, { id: "m1", role: "user" }];
  it("counts only a reply that follows the sent message, whoever fetched it", () => {
    expect(repliedAfter(log, "m1")).toBe(false);
    expect(repliedAfter([...log, { id: "r1", role: "assistant" }], "m1")).toBe(true);
    expect(repliedAfter(log, "missing")).toBe(false);
  });
});

describe("D12.M8 bold in a reply", () => {
  it("shows bold without the asterisks and keeps the text escaped", () => {
    const html = renderRowHtml({ id: "a", role: "assistant", content: "Takes **five <b>days**." });
    expect(html).toContain("Takes <strong>five &lt;b&gt;days</strong>.");
    expect(renderRowHtml({ id: "u", role: "user", content: "**me**" })).toContain("**me**");
  });
});
