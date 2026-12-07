import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BOT_COLORS } from "@/lib/bot-color";
import { LiveComposer, composerButtonMode, composerKeyAction } from "./LiveComposer";

describe("LiveComposer", () => {
  it("sends on Enter and keeps Shift+Enter for a new line", () => {
    expect(composerKeyAction({ key: "Enter" })).toBe("submit");
    expect(composerKeyAction({ key: "Enter", shiftKey: true })).toBe("none");
    expect(composerKeyAction({ key: "a" })).toBe("none");
  });

  it("does not send while an IME composition is open", () => {
    expect(composerKeyAction({ key: "Enter", isComposing: true })).toBe("none");
    expect(composerKeyAction({ key: "Enter", nativeEvent: { isComposing: true } })).toBe("none");
  });

  it("turns the send button into a stop button only when busy with nothing typed", () => {
    const onStop = vi.fn();
    expect(composerButtonMode({ busy: true, value: "", onStop })).toBe("stop");
    expect(composerButtonMode({ busy: true, value: "next", onStop })).toBe("send");
    expect(composerButtonMode({ busy: true, value: "" })).toBe("send");
    expect(composerButtonMode({ busy: false, value: "", onStop })).toBe("send");

    const busy = renderToStaticMarkup(<LiveComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} busy onStop={onStop} />);
    expect(busy).toContain('aria-label="Stop"');
    expect(busy).not.toContain('aria-label="Send"');
  });

  it("keeps the legacy test hooks and disables send for empty input", () => {
    const markup = renderToStaticMarkup(<LiveComposer variant="card" label="Ask the crew" value="" onChange={vi.fn()} onSubmit={vi.fn()} />);
    expect(markup).toContain("msg-input");
    expect(markup).toContain("send-btn");
    expect(markup).toContain("Ask the crew");
    expect(markup).toMatch(/aria-label="Send"[^>]*disabled/);
  });

  it("renders the pill with attach and slots", () => {
    const markup = renderToStaticMarkup(
      <LiveComposer value="hi" onChange={vi.fn()} onSubmit={vi.fn()} placeholder="Message Iva" onAttach={vi.fn()} trailing={<span>mic</span>} above={<span>@Iva</span>} />
    );
    expect(markup).toContain("lcz-pill");
    expect(markup).toContain('placeholder="Message Iva"');
    expect(markup).toContain('aria-label="Attach a file"');
    expect(markup).toContain("mic");
    expect(markup).toContain("@Iva");
  });

  it("adds the visual overlay only for a resolved mention", () => {
    const draft = (value: string) => renderToStaticMarkup(<LiveComposer
      value={value} onChange={vi.fn()} onSubmit={vi.fn()}
      mentionTargets={[{ name: "Bit 3", color: BOT_COLORS[0] }]}
    />);
    expect(draft("@Bi")).not.toContain("lcz-highlight-input");
    expect(draft("@Bit 3 hey")).toMatch(/class="lcz-highlight" aria-hidden="true"><span[^>]*>@Bit 3<\/span> hey/);
  });
  it("queues a typed message while busy when a stop handler exists, and lets canSend override empty text", () => {
    const sendable = (markup: string) => /<button[^>]*aria-label="Send"[^>]*>/.exec(markup)?.[0] ?? "";
    const queued = renderToStaticMarkup(<LiveComposer value="next" onChange={vi.fn()} onSubmit={vi.fn()} busy onStop={vi.fn()} />);
    expect(sendable(queued)).not.toContain("disabled");
    const noQueue = renderToStaticMarkup(<LiveComposer value="next" onChange={vi.fn()} onSubmit={vi.fn()} busy />);
    expect(sendable(noQueue)).toContain("disabled");
    const filesOnly = renderToStaticMarkup(<LiveComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} canSend />);
    expect(sendable(filesOnly)).not.toContain("disabled");
  });
});
