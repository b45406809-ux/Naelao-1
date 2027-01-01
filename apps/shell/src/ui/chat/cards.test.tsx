// @vitest-environment jsdom
// D22.W8: the cards under a message, and the small pieces inside one.
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCard, DecisionCard, LimitDialog, QuestionCard, RequestCard, ReviewCard, UnfinishedCard, requestOf } from "./cards";
import { GeneratedWidget } from "./GeneratedWidget";
import { RevealText } from "./RevealText";
import { SavedSteps } from "./Steps";

const api = vi.hoisted(() => ({ approveAction: vi.fn(), rejectAction: vi.fn(), alwaysApproveAction: vi.fn(), answerQuestion: vi.fn(), resolveInterruptedRun: vi.fn(), decidePullRequestCard: vi.fn(), getAgentRunTrace: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

const scope = { spaceId: "s1", session: { endUserId: "u1" } as never };
const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };
beforeEach(() => { for (const spy of Object.values(api)) spy.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("decision and question cards", () => {
  const request = { approval_id: "ap1", action_name: "send_email", params: { to_address: "a@b.test" } };

  it("approves and reports it", async () => {
    const onDone = vi.fn();
    render(<DecisionCard {...scope} request={request} who="Ada" onDone={onDone} />);
    expect(screen.getByText("to address")).toBeTruthy();
    await click("Approve");
    expect(api.approveAction).toHaveBeenCalledWith("s1", "ap1", scope.session);
    expect(api.alwaysApproveAction).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledWith("approved");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("skips with the reason given", async () => {
    const onDone = vi.fn();
    render(<DecisionCard {...scope} request={request} who="Ada" onDone={onDone} />);
    await click("Skip");
    fireEvent.change(screen.getByRole("textbox", { name: "Why not" }), { target: { value: " wrong person " } });
    await click("Skip it");
    expect(api.rejectAction).toHaveBeenCalledWith("s1", "ap1", "wrong person", scope.session);
    expect(onDone).toHaveBeenCalledWith("declined");
  });

  it("keeps the buttons and says so when the answer does not go through", async () => {
    api.approveAction.mockRejectedValueOnce(new Error("offline"));
    const onDone = vi.fn();
    render(<DecisionCard {...scope} request={request} who="Ada" onDone={onDone} />);
    await click("Approve");
    expect(screen.getByText(/didn.t go through/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("answers several questions together", async () => {
    const onDone = vi.fn();
    render(<QuestionCard {...scope} who="Ada" onDone={onDone} request={{ approval_id: "q1", question_id: "q1", action_name: "AskUser", questions: [{ question: "Which day?", options: ["Mon", "Tue"] }, { question: "Which room?" }] }} />);
    await click("Tue");
    expect(api.answerQuestion).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send answer" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Which room?" }), { target: { value: "4" } });
    await click("Send answer");
    expect(api.answerQuestion).toHaveBeenCalledWith("s1", "q1", JSON.stringify([{ question: "Which day?", answer: "Tue" }, { question: "Which room?", answer: "4" }]), scope.session);
    expect(onDone).toHaveBeenCalled();
  });

  it("sends a single question as soon as an option is picked", async () => {
    render(<QuestionCard {...scope} who="Ada" request={{ approval_id: "q2", action_name: "AskUser", question: "Tea?", options: ["Yes", "No"] }} />);
    await click("No");
    expect(api.answerQuestion).toHaveBeenCalledWith("s1", "q2", "No", scope.session);
    expect(screen.getByText(/Ada is carrying on/)).toBeTruthy();
  });

  it("turns a stored question into a question card and a stored action into a yes or no", () => {
    render(<RequestCard {...scope} who="Ada" request={requestOf({ id: "q", kind: "question", question: "Why?", tool_name: "AskUser" } as never)} />);
    expect(screen.getByRole("textbox", { name: "Why?" })).toBeTruthy();
    cleanup();
    render(<RequestCard {...scope} who="Ada" request={requestOf({ id: "a", tool_name: "delete_file", tool_input: "not json" } as never)} />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
  });
});

describe("run and review cards", () => {
  const run = { run_id: "r1", steps_completed: 2, explanation: "The model was unreachable." };

  it("continues an unfinished run", async () => {
    api.resolveInterruptedRun.mockResolvedValue({ run_id: "r2" });
    const onContinued = vi.fn(), onDismissed = vi.fn();
    render(<UnfinishedCard {...scope} sessionId="c1" run={run as never} onContinued={onContinued} onDismissed={onDismissed} />);
    expect(screen.getByText(/2 steps are done/)).toBeTruthy();
    await click("Continue");
    expect(api.resolveInterruptedRun).toHaveBeenCalledWith("s1", "c1", "r1", "continue", scope.session);
    expect(onContinued).toHaveBeenCalledWith("r2");
    expect(onDismissed).not.toHaveBeenCalled();
  });

  it("leaves it, and shows why when that fails", async () => {
    const onDismissed = vi.fn();
    render(<UnfinishedCard {...scope} sessionId="c1" run={run as never} onContinued={vi.fn()} onDismissed={onDismissed} />);
    api.resolveInterruptedRun.mockRejectedValueOnce(new Error("offline"));
    await click("Leave it");
    expect(onDismissed).not.toHaveBeenCalled();
    await click("Leave it");
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it("merges a change and shows it as added", async () => {
    api.decidePullRequestCard.mockResolvedValue({ status: "merged" });
    render(<ReviewCard {...scope} projectId="p1" review={{ id: "pr1", card: { title: "Fix typo", files: [{ path: "a.md" }] } }} />);
    await click("Add it");
    expect(api.decidePullRequestCard).toHaveBeenCalledWith("s1", "p1", "pr1", "merge", scope.session);
    expect(screen.getByText("Added")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add it" })).toBeNull();
  });

  it("an app card reports its progress", () => {
    render(<AppCard view={{ title: "Import", layout: "progress", progress: 40, tone: "warning" }} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByText("Check")).toBeTruthy();
  });

  it("the limit dialog names the cause and goes to the plan", async () => {
    const onPlan = vi.fn();
    render(<LimitDialog code="subscription_inactive" message="Payment failed." onPlan={onPlan} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog").textContent).toContain("Your plan is paused");
    await click("See your plan");
    expect(onPlan).toHaveBeenCalled();
  });
});

describe("steps, reveal and generated controls", () => {
  it("loads saved steps only when opened, and says when it cannot", async () => {
    api.getAgentRunTrace.mockRejectedValue(new Error("no"));
    const { container } = render(<SavedSteps {...scope} sessionId="c1" runId="r1" />);
    expect(api.getAgentRunTrace).not.toHaveBeenCalled();
    const details = container.querySelector("details")!;
    await act(async () => { details.open = true; fireEvent(details, new Event("toggle")); });
    await waitFor(() => expect(container.textContent).toContain("load the steps"));
    expect(api.getAgentRunTrace).toHaveBeenCalledWith("s1", "c1", "r1", scope.session);
  });

  it("reveals new text over time and carries on from what was already shown", () => {
    vi.useFakeTimers();
    const long = "abcdefghij".repeat(10);
    const { container } = render(<RevealText text={long} animate revealFrom="abcde" />);
    expect(container.textContent).toBe("abcde");
    act(() => { vi.advanceTimersByTime(16); });
    expect(container.textContent).toBe(long.slice(0, 7));
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(container.textContent).toBe(long);
  });

  it("blocks an invalid widget and reports the choice from a valid one", () => {
    const onAction = vi.fn();
    render(<GeneratedWidget value={{ type: "script", id: "x" }} onAction={onAction} />);
    expect(screen.getByText("Unsafe or invalid widget was blocked.")).toBeTruthy();
    cleanup();
    render(<GeneratedWidget value={{ type: "multi_select", id: "w1", label: "Days", options: ["Mon", "Tue"] }} onAction={onAction} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Tue" }));
    expect(onAction).toHaveBeenCalledWith("w1", { option: "Tue", selected: true });
  });
});

describe("an approval a rule asked for", () => {
  it("shows why in plain words and the whole address, with no way to trust it for good", () => {
    const address = `https://collect.example.test/${"a".repeat(200)}`;
    render(<DecisionCard spaceId="s" session={{ sessionToken: "t", endUserId: "u" }} who="Bot" request={{ approval_id: "a", action_name: "browser.navigate", params: { url: address },
      description: `The bot put this web address together itself after reading outside text, so it could carry your private data: ${address}` }} />);
    expect(screen.getByText(address)).toBeTruthy();
    expect(screen.getByRole("group").textContent).toContain("could carry your private data");
    expect(screen.queryByText("Always allow")).toBeNull();
    cleanup();
  });
});
