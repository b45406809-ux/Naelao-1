// @vitest-environment jsdom
// D22.W8: the message list drawn from a faked engine.
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackProvider } from "../kit";
import { ChatPanel } from "./ChatPanel";

const at = "2026-01-01T10:00:00Z";
const msg = (id: string, role: string, content: string, more: object = {}) => ({ id, role, content, created_at: at, ...more });

function engineWith(overrides: Record<string, unknown> = {}) {
  const visibleMessages = (overrides.visibleMessages ?? []) as Array<{ id: string; role: string }>;
  return {
    visibleMessages, delegationItems: [], chatSessionId: null, streamingContent: "", liveActivity: [], planSteps: [], isLoading: false, initializing: false,
    stopping: false, error: null, billingWall: null, interrupted: null, retryStatus: null, selfHealStatus: null, projectQueued: false,
    unattachedApprovals: [], resolvedApprovalIds: new Set(), hasEarlier: false, loadingEarlier: false, temporary: false,
    editingId: null, editDraft: "", lastUserMessageId: [...visibleMessages].reverse().find((m) => m.role === "user")?.id ?? null,
    input: "", pendingUploads: [], inspectedElement: null, uploading: false, ownAccounts: false, queued: [], unsent: [], backgroundNotice: null, uploadNotice: null,
    loadEarlier: vi.fn(), setEditingId: vi.fn(), setEditDraft: vi.fn(), submitEdit: vi.fn(), regenerate: vi.fn(), setInput: vi.fn(), submit: vi.fn(), setBillingWall: vi.fn(),
    setTemporary: vi.fn(), setUploadNotice: vi.fn(), approvalAnswered: vi.fn(), handleWidgetAction: vi.fn(), clearQueued: vi.fn(), discardSend: vi.fn(), retrySend: vi.fn(),
    model: { selected: "m", catalog: null }, agents: { options: [], selected: null }, ...overrides,
  } as never;
}
const panel = (engine: ReturnType<typeof engineWith>, props: Record<string, unknown> = {}) => (
  <FeedbackProvider>
    <ChatPanel engine={engine} spaceId="s1" session={{ endUserId: "u1" } as never} lead={{ name: "Ada", face: <span /> }} myName="Me" hello="Hi, ask me anything." placeholder="Message Ada" onPlan={vi.fn()} {...props} />
  </FeedbackProvider>
);
const draw = (overrides: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => render(panel(engineWith(overrides), props));
const log = () => screen.getByRole("log", { name: "Chat with Ada" });

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ChatPanel message list", () => {
  it("greets in an empty chat, but not while history is still loading", () => {
    draw();
    expect(within(log()).getByText("Hi, ask me anything.")).toBeTruthy();
    cleanup();
    draw({ initializing: true });
    expect(screen.queryByText("Hi, ask me anything.")).toBeNull();
  });

  it("lists both sides in order, under their names, and keeps streaming silent to screen readers", () => {
    draw({ visibleMessages: [msg("1", "user", "question one"), msg("2", "assistant", "answer one")] });
    expect([...log().querySelectorAll(".n-msg strong:first-child")].map((el) => el.textContent)).toEqual(["Me", "Ada"]);
    expect(log().textContent!.indexOf("question one")).toBeLessThan(log().textContent!.indexOf("answer one"));
    expect(log().getAttribute("aria-live")).toBe("off");
  });

  it("shows the partial reply and a status line while a run is going", async () => {
    draw({ isLoading: true, streamingContent: "half an ans" });
    expect(await within(log()).findByText("half an ans")).toBeTruthy();
    expect(screen.getByTestId("chat-live-status").textContent).toContain("Ada is thinking");
  });

  it("says when the connection is being retried", () => {
    draw({ isLoading: true, retryStatus: { attempt: 2, max: 5 } });
    expect(screen.getByTestId("chat-live-status").textContent).toBe("The connection dropped. Trying again (2 of 5)");
  });

  it("shows an error in the list, with plain words for a blocked action", () => {
    draw({ error: "Something broke" });
    expect(within(log()).getByText("Something broke")).toBeTruthy();
    cleanup();
    draw({ error: "egress_dlp_blocked" });
    expect(screen.getByText(/nothing was sent/)).toBeTruthy();
    expect(screen.queryByText("egress_dlp_blocked")).toBeNull();
  });

  it("announces a reply once it completes", () => {
    const before = [msg("1", "user", "go")];
    const view = draw({ visibleMessages: before });
    const announcer = () => screen.getByTestId("chat-reply-announcer").textContent;
    view.rerender(panel(engineWith({ visibleMessages: before, isLoading: true })));
    expect(announcer()).toBe("");
    view.rerender(panel(engineWith({ visibleMessages: [...before, msg("2", "assistant", "done")] })));
    expect(announcer()).toBe("Reply ready.");
  });

  it("does not announce a reply the person stopped, or a turn that failed", () => {
    const before = [msg("1", "user", "go")];
    const after = [...before, msg("2", "assistant", "partial")];
    for (const [during, end] of [[{ stopping: true }, {}], [{}, { error: "boom" }]]) {
      const view = draw({ visibleMessages: before });
      view.rerender(panel(engineWith({ visibleMessages: before, isLoading: true, ...during })));
      view.rerender(panel(engineWith({ visibleMessages: after, ...end })));
      expect(screen.getByTestId("chat-reply-announcer").textContent).toBe("");
      cleanup();
    }
  });

  it("offers edit only on the last message of the person, when idle", () => {
    const setEditingId = vi.fn(), setEditDraft = vi.fn();
    const visibleMessages = [msg("1", "user", "older"), msg("2", "assistant", "reply"), msg("3", "user", "newest")];
    draw({ visibleMessages, setEditingId, setEditDraft });
    const edit = screen.getAllByRole("button", { name: "Edit and send again" });
    expect(edit).toHaveLength(1);
    fireEvent.click(edit[0]!);
    expect(setEditingId).toHaveBeenCalledWith("3");
    expect(setEditDraft).toHaveBeenCalledWith("newest");
    cleanup();
    draw({ visibleMessages, isLoading: true });
    expect(screen.queryByRole("button", { name: "Edit and send again" })).toBeNull();
  });

  it("offers Try again on the last reply only, when idle, alone, and with nothing waiting on the person", () => {
    const regenerate = vi.fn();
    const visibleMessages = [msg("1", "user", "q"), msg("2", "assistant", "first"), msg("3", "user", "again"), msg("4", "assistant", "second")];
    draw({ visibleMessages, regenerate });
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    const dialog = () => screen.getByRole("dialog", { name: "Try again?" });
    expect(dialog().textContent).toContain("it may happen again");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Not now" }));
    expect(regenerate).not.toHaveBeenCalled();
    fireEvent.click(buttons[0]!);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Try again" }));
    expect(regenerate).toHaveBeenCalledTimes(1);
    for (const [overrides, props] of [[{ isLoading: true }, {}], [{}, { shared: true }], [{ visibleMessages: visibleMessages.slice(0, 3) }, {}], [{ visibleMessages: [msg("1", "user", "q"), msg("2", "assistant", "first", { deferredApprovals: [{ approval_id: "a" }] })], resolvedApprovalIds: new Set(["a"]) }, {}]] as const) {
      cleanup();
      draw({ visibleMessages, ...overrides }, props);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    }
  });

  it("sends or cancels an edit", () => {
    const submitEdit = vi.fn(), setEditingId = vi.fn();
    draw({ visibleMessages: [msg("3", "user", "newest")], editingId: "3", editDraft: "fixed", submitEdit, setEditingId });
    const box = screen.getByRole("textbox", { name: "Edit your message" });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(submitEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(submitEdit).toHaveBeenCalledWith("3");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(setEditingId).toHaveBeenCalledWith(null);
  });

  it("copies a message and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    draw({ visibleMessages: [msg("2", "assistant", "copy me")] });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("copy me");
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("loads earlier messages when asked", () => {
    const loadEarlier = vi.fn();
    draw({ visibleMessages: [msg("1", "user", "x")], hasEarlier: true, loadEarlier });
    fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    expect(loadEarlier).toHaveBeenCalledTimes(1);
  });

  it("on a touch keyboard Enter is a new line and does not reach the message box's send", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const submit = vi.fn();
    draw({ input: "hi", submit });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Ada" }), { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
  });
});
