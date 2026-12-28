import { describe, expect, it } from "vitest";
import { botReplyAllowed, botReplyHeaders, classifyAutoReply, looksLikeMachineLoop, type MailHeader } from "./loop-guard.js";

// B12 loop safety: 24 simulated hours of our bot mailing each kind of automatic correspondent. The count is how many
// replies our bot sends in the thread. Target: at most 3.
const DAY = 86_400_000;

/** `theirs` answers each of our replies after `delayMs`; a person writes the first message. */
function simulate(theirs: MailHeader[], delayMs: number): number {
  const thread: Array<{ direction: string; at: number }> = [];
  let sent = 0, headers: MailHeader[] = [];
  for (let at = 0; at < DAY;) {
    thread.push({ direction: "inbound", at });
    const lastDay = thread.filter((message) => at - message.at <= DAY);
    const hour = lastDay.filter((message) => message.direction === "outbound" && at - message.at <= 3_600_000).length;
    const wake = !classifyAutoReply({ headers, from: "them@example.com" }).autoReply && botReplyAllowed(hour) && !looksLikeMachineLoop(lastDay);
    if (!wake) break;
    sent += 1;
    thread.push({ direction: "outbound", at: at + 2_000 });
    headers = theirs;
    at += 2_000 + delayMs;
  }
  return sent;
}

describe("B12 loop safety", () => {
  const asHeaders = Object.entries(botReplyHeaders()).map(([key, value]) => ({ key, value }));
  it.each([
    ["another of our bots", asHeaders, 5_000],
    ["a vacation responder that marks its mail", [{ key: "Auto-Submitted", value: "auto-replied" }], 3_000],
    ["a bulk responder", [{ key: "Precedence", value: "bulk" }], 3_000],
    ["a responder with no headers", [], 3_000],
    ["a slow bot with no headers", [], 45_000],
  ] as const)("sends at most 3 replies to %s", (_name, theirs, delay) => {
    expect(simulate([...theirs], delay)).toBeLessThanOrEqual(3);
  });

  it("keeps answering a person who takes minutes to write back", () => {
    expect(simulate([], 30 * 60_000)).toBeGreaterThan(20);
  });
});
