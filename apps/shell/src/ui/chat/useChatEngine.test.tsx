// @vitest-environment jsdom
// D22.W8: the transport hook, driven through its public return value with the network faked.
import * as React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/request";
import { useChatEngine } from "./useChatEngine";

const api = vi.hoisted(() => ({
  getMessages: vi.fn(), startSession: vi.fn(), sendMessage: vi.fn(), cancelRun: vi.fn(), pollRun: vi.fn(),
  getStreamUrl: vi.fn(), uploadChatFiles: vi.fn(), truncateMessagesFrom: vi.fn(), getActiveRun: vi.fn(), getInterruptedRun: vi.fn(), listApprovals: vi.fn(), getShellManifest: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));
vi.mock("@/lib/usage-api", () => ({ getSpaceUsage: () => Promise.resolve(null) }));
vi.mock("@/lib/model-catalog", () => ({ useModelCatalog: () => ({ catalog: null }) }));
vi.mock("@/lib/realtime", () => ({ watchGroupChat: () => () => {} }));

class FakeStream {
  static all: FakeStream[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeStream.all.push(this); }
  close() { this.closed = true; }
  frame(data: object) { act(() => { this.onmessage?.({ data: JSON.stringify(data) }); }); }
}

const session = { endUserId: "u1", sessionToken: "t" } as never;
const start = (options: Record<string, unknown> = {}) => renderHook(() => useChatEngine({ spaceId: "s1", session, ...options }));
type Hook = ReturnType<typeof start>;
const ready = async (hook: Hook) => { await waitFor(() => expect(hook.result.current.initializing).toBe(false)); };
const type = (hook: Hook, text: string) => act(() => hook.result.current.setInput(text));
const submit = async (hook: Hook, text: string) => { type(hook, text); await act(async () => { await hook.result.current.submit(); }); };
const stream = async (count = 1) => { await waitFor(() => expect(FakeStream.all).toHaveLength(count)); return FakeStream.all[count - 1]!; };
const answers = (hook: Hook) => hook.result.current.messages.filter((m) => m.role === "assistant").map((m) => m.content);
const goals = () => api.sendMessage.mock.calls.map((call) => call[2]);

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); FakeStream.all = [];
  vi.stubGlobal("EventSource", FakeStream);
  api.getMessages.mockResolvedValue([]);
  api.startSession.mockResolvedValue({ id: "chat1" });
  let runs = 0;
  api.sendMessage.mockImplementation(async () => ({ userMessage: { id: "m" }, agentRunId: `run${++runs}` }));
  api.cancelRun.mockResolvedValue({});
  api.truncateMessagesFrom.mockResolvedValue({ deleted: 2 });
  api.getStreamUrl.mockResolvedValue("https://stream.test/x");
  api.getActiveRun.mockResolvedValue({ active: false });
  api.pollRun.mockResolvedValue({ id: "run1", status: "running" });
  api.getInterruptedRun.mockResolvedValue(null);
  api.listApprovals.mockResolvedValue([]);
  api.getShellManifest.mockResolvedValue({ model: null });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("useChatEngine attachments", () => {
  const file = (name: string, size = 1) => Object.defineProperty(new File(["x"], name), "size", { value: size });
  const attach = async (hook: Hook, files: File[]) => { await act(async () => { await hook.result.current.attachFiles(files); }); };

  it("says why before uploading a program or a file that is too large", async () => {
    const hook = start(); await ready(hook);
    for (const [files, words] of [
      [[file("setup.exe")], "\"setup.exe\" is a program, so it can't be attached."],
      [[file("film.mp4", 60 * 1024 * 1024)], "\"film.mp4\" is over the 20 MB limit."],
      [[1, 2, 3, 4].map((n) => file(`part${n}.zip`, 16 * 1024 * 1024)), "Those files are over 60 MB together. Attach fewer at once."],
    ] as const) {
      await attach(hook, [...files]);
      expect(hook.result.current.uploadNotice).toBe(words);
    }
    expect(api.uploadChatFiles).not.toHaveBeenCalled();
  });

  it("says what the server refused", async () => {
    const hook = start(); await ready(hook);
    api.uploadChatFiles.mockRejectedValue(new ApiError("no", 415, "file_type_not_allowed"));
    await attach(hook, [file("photo.png")]);
    expect(hook.result.current.uploadNotice).toBe("\"photo.png\" is a program, so it can't be attached.");
  });
});

describe("useChatEngine transport", () => {
  it("sends, shows the reply as it streams, then keeps one finished answer", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "  hello  ");
    expect(goals()).toEqual(["hello"]);
    expect(hook.result.current.input).toBe("");
    expect(hook.result.current.isLoading).toBe(true);
    expect(hook.result.current.messages.map((m) => [m.role, m.content])).toEqual([["user", "hello"]]);
    const es = await stream();
    es.frame({ type: "delta", content: "The ", offset: 0 });
    es.frame({ type: "delta", content: "answer", offset: 4 });
    es.frame({ type: "delta", content: "answer", offset: 4 });
    expect(hook.result.current.streamingContent).toBe("The answer");
    es.frame({ type: "done", status: "completed", run_id: "run1", final_answer: "The answer" });
    es.frame({ type: "done", status: "completed", run_id: "run1", final_answer: "The answer" });
    expect(answers(hook)).toEqual(["The answer"]);
    expect(hook.result.current.isLoading).toBe(false);
    expect(hook.result.current.streamingContent).toBe("");
    expect(es.closed).toBe(true);
  });

  it("does not send an empty message", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "   ");
    expect(api.startSession).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("refuses a second direct send while a run is in flight", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "first");
    await stream();
    await act(async () => { await hook.result.current.send("second"); });
    expect(goals()).toEqual(["first"]);
    expect(hook.result.current.messages.map((m) => m.content)).toEqual(["first"]);
  });

  it("stops the run in flight and reports no error for a stop the person asked for", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "long job");
    const es = await stream();
    await act(async () => { await hook.result.current.stop(); });
    expect(api.cancelRun).toHaveBeenCalledWith("s1", "chat1", "run1", session);
    expect(hook.result.current.stopping).toBe(true);
    es.frame({ type: "done", status: "cancelled", run_id: "run1", error: "Stopped by you" });
    expect(hook.result.current.stopping).toBe(false);
    expect(hook.result.current.isLoading).toBe(false);
    expect(hook.result.current.error).toBeNull();
  });

  it("stops the run now going, not the one before it", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "first");
    (await stream()).frame({ type: "done", status: "completed", run_id: "run1", final_answer: "one" });
    await submit(hook, "second");
    await stream(2);
    await act(async () => { await hook.result.current.stop(); });
    expect(api.cancelRun).toHaveBeenCalledWith("s1", "chat1", "run2", session);
  });

  it("asks again for the last message, removing the saved exchange first", async () => {
    api.sendMessage.mockImplementationOnce(async (...args: unknown[]) => {
      (args[6] as { onPosted: (m: { id: string }) => void }).onPosted({ id: "saved1" });
      return { agentRunId: "run1" };
    });
    const hook = start(); await ready(hook);
    await submit(hook, "question");
    (await stream()).frame({ type: "done", status: "completed", run_id: "run1", final_answer: "one" });
    await act(async () => { await hook.result.current.regenerate(); });
    expect(api.truncateMessagesFrom).toHaveBeenCalledWith("s1", "chat1", "saved1", session);
    expect(goals()).toEqual(["question", "question"]);
    expect(answers(hook)).toEqual([]);
    expect(hook.result.current.messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("a run start refused after the message was saved still removes the pending bubble", async () => {
    api.sendMessage.mockImplementationOnce(async (...args: unknown[]) => {
      (args[6] as { onPosted: (m: { id: string }) => void }).onPosted({ id: "saved1" });
      throw new ApiError("Nope", 400, "x_refused");
    });
    const hook = start(); await ready(hook);
    await submit(hook, "keep me");
    expect(hook.result.current.messages).toEqual([]);
  });

  it("a refused send removes the pending bubble, shows the reason and keeps the words for a retry", async () => {
    api.sendMessage.mockRejectedValueOnce(new ApiError("Nope, not allowed", 400, "x_refused"));
    const hook = start(); await ready(hook);
    await submit(hook, "keep me");
    expect(hook.result.current.error).toBeTruthy();
    expect(hook.result.current.isLoading).toBe(false);
    expect(hook.result.current.messages).toEqual([]);
    expect(hook.result.current.unsent.map((entry) => [entry.text, entry.refused])).toEqual([["keep me", true]]);
    await act(async () => { hook.result.current.retrySend(hook.result.current.unsent[0]!.id); });
    await waitFor(() => expect(goals()).toEqual(["keep me", "keep me"]));
    await waitFor(() => expect(hook.result.current.unsent).toEqual([]));
    expect(hook.result.current.error).toBeNull();
  });

  it("shows a run that failed as an error, not as an answer", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "break");
    (await stream()).frame({ type: "done", status: "failed", run_id: "run1", error: "boom" });
    expect(hook.result.current.error).toBeTruthy();
    expect(answers(hook)).toEqual([]);
    expect(hook.result.current.isLoading).toBe(false);
  });

  it("raises the billing wall instead of an error banner when the plan stops a run", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "spend");
    (await stream()).frame({ type: "done", status: "failed", run_id: "run1", error: "out", error_code: "insufficient_credits" });
    expect(hook.result.current.billingWall).toEqual({ code: "insufficient_credits", message: "out" });
    expect(hook.result.current.error).toBeNull();
  });

  it("falls back to polling when the stream drops and finishes with one answer", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "drop");
    const es = await stream();
    es.frame({ type: "delta", content: "Recovered ", offset: 0 });
    api.pollRun.mockResolvedValue({ id: "run1", status: "completed", final_answer: "Recovered answer" });
    act(() => { es.onerror?.(); });
    expect(hook.result.current.isLoading).toBe(true);
    await waitFor(() => expect(answers(hook)).toEqual(["Recovered answer"]), { timeout: 5_000 });
    expect(hook.result.current.isLoading).toBe(false);
  });

  it("queues what is typed during a run and sends it in order afterwards", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "first");
    const es = await stream();
    await submit(hook, "second");
    await submit(hook, "third");
    expect(goals()).toEqual(["first"]);
    expect(hook.result.current.queued.map((entry) => entry.text)).toEqual(["second", "third"]);
    es.frame({ type: "done", status: "completed", run_id: "run1", final_answer: "one" });
    await waitFor(() => expect(goals()).toEqual(["first", "second"]));
    expect(hook.result.current.queued.map((entry) => entry.text)).toEqual(["third"]);
    (await stream(2)).frame({ type: "done", status: "completed", run_id: "run2", final_answer: "two" });
    await waitFor(() => expect(goals()).toEqual(["first", "second", "third"]));
  });

  it("clearing the queue means nothing more is sent", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "first");
    const es = await stream();
    await submit(hook, "second");
    act(() => hook.result.current.clearQueued());
    es.frame({ type: "done", status: "completed", run_id: "run1", final_answer: "one" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(goals()).toEqual(["first"]);
    expect(hook.result.current.queued).toEqual([]);
  });

  it("keeps a draft across a remount, per chat", async () => {
    const first = start({ sessionKey: "bot-a" }); await ready(first);
    type(first, "half written");
    first.unmount();
    const other = start({ sessionKey: "bot-b" }); await ready(other);
    expect(other.result.current.input).toBe("");
    other.unmount();
    const back = start({ sessionKey: "bot-a" }); await ready(back);
    expect(back.result.current.input).toBe("half written");
  });

  it("loads the history of an existing chat", async () => {
    api.getMessages.mockResolvedValue([{ id: "a", role: "user", content: "earlier", created_at: "2026-01-01T00:00:00Z" }, { id: "b", role: "system", content: "hidden", created_at: "2026-01-01T00:00:00Z" }]);
    const hook = start({ sessionId: "chat9" }); await ready(hook);
    expect(api.getMessages).toHaveBeenCalledWith("s1", "chat9", session);
    expect(hook.result.current.visibleMessages.map((m) => m.content)).toEqual(["earlier"]);
  });

  // Android keeps a page you leave but freezes it: the stream dies without a word and nothing mounts again.
  const comeBack = async () => { await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); };

  it("follows the run again after coming back to a page whose stream went quiet", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "search 100 times");
    const old = await stream();
    api.getActiveRun.mockResolvedValue({ active: true, run_id: "run1", partial_answer: "40 so far" });
    await comeBack();
    expect(hook.result.current.streamingContent).toBe("40 so far");
    const fresh = await stream(2);
    expect(old.closed).toBe(true);
    fresh.frame({ type: "done", run_id: "run1", status: "completed", final_answer: "100 worked" });
    expect(answers(hook)).toEqual(["100 worked"]);
    expect(hook.result.current.isLoading).toBe(false);
  });

  it("shows the saved answer on return when the run ended while away", async () => {
    const hook = start(); await ready(hook);
    await submit(hook, "search 100 times");
    const old = await stream();
    api.getMessages.mockResolvedValue([{ id: "m", role: "user", content: "search 100 times" }, { id: "a", role: "assistant", content: "100 worked" }]);
    api.pollRun.mockResolvedValue({ id: "run1", status: "completed", final_answer: "100 worked" });
    await comeBack();
    expect(answers(hook)).toEqual(["100 worked"]);
    expect(hook.result.current.isLoading).toBe(false);
    expect(old.closed).toBe(true);
  });
});
