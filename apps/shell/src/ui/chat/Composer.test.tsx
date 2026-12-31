// @vitest-environment jsdom
// D22.W8: what the message box does with keys, buttons and files. The engine is a plain fake.
import * as React from "react";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import type { MentionTarget } from "./mentions";

afterEach(cleanup);

const mentions = [{ name: "Mara", color: { hex: "#111111" } }, { name: "Max", color: { hex: "#222222" } }] as unknown as MentionTarget[];

function setup(overrides: Record<string, unknown> = {}, typed = "") {
  const spies = { submit: vi.fn(), stop: vi.fn(), attachFiles: vi.fn(), setPendingUploads: vi.fn(), setInspectedElement: vi.fn(), input: vi.fn() };
  function Harness() {
    const [input, setInput] = React.useState(typed);
    const engine = {
      isLoading: false, stopping: false, pendingUploads: [], inspectedElement: null,
      selfHealStatus: null, chatSessionId: null, uploading: false, ownAccounts: false, setUploadNotice: vi.fn(), ...spies, ...overrides,
    };
    return <Composer engine={{ ...engine, input, setInput: (text: string) => { spies.input(text); setInput(text); } } as never} spaceId="s1" session={{} as never} placeholder="Message Bot" mentions={mentions} />;
  }
  const view = render(<Harness />);
  const box = screen.getByRole("textbox", { name: "Message Bot" }) as HTMLTextAreaElement;
  const write = (value: string) => { fireEvent.focus(box); fireEvent.change(box, { target: { value, selectionStart: value.length } }); };
  return { ...view, ...spies, box, write };
}

describe("Composer", () => {
  it("sends on Enter and leaves Shift+Enter as a new line", () => {
    const { box, submit } = setup({}, "hi");
    expect(fireEvent.keyDown(box, { key: "Enter", shiftKey: true })).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does not send while an input method is composing", () => {
    const { box, submit } = setup({}, "にほん");
    const composing = createEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent(box, composing);
    expect(submit).not.toHaveBeenCalled();
  });

  it("does not send blank text, by key or button", () => {
    const { box, submit } = setup({}, "   ");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it("sends with the button", () => {
    const { submit, write } = setup();
    write("hello");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("offers Stop during a run, and Send next once something is typed", () => {
    const { stop, submit, write } = setup({ isLoading: true });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledTimes(1);
    write("also this");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send next" }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("disables Stop while the stop is on its way", () => {
    setup({ isLoading: true, stopping: true });
    expect(screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled")).toBe(true);
  });

  it("completes a mention with the keyboard instead of sending", () => {
    const { box, write, submit, input } = setup();
    write("ask @Ma");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([expect.stringContaining("Mara"), expect.stringContaining("Max")]);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(input).toHaveBeenLastCalledWith("ask @Max ");
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes the mention list with Escape", () => {
    const { box, write } = setup();
    write("@Ma");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("attaches pasted and chosen files, and lets a pending one be removed", () => {
    const { box, attachFiles, setPendingUploads, container } = setup({ pendingUploads: [{ key: "k1", name: "a.txt" }] });
    const file = new File(["x"], "shot.png", { type: "image/png" });
    fireEvent.paste(box, { clipboardData: { files: [file] } });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    expect(attachFiles.mock.calls).toEqual([[[file]], [[file]]]);
    fireEvent.click(screen.getByRole("button", { name: "Remove a.txt" }));
    const update = setPendingUploads.mock.calls[0]![0] as (now: Array<{ key: string }>) => unknown[];
    expect(update([{ key: "k1" }, { key: "k2" }])).toEqual([{ key: "k2" }]);
  });

  it("can send attachments with no words", () => {
    const { submit } = setup({ pendingUploads: [{ key: "k1", name: "a.txt" }] });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
