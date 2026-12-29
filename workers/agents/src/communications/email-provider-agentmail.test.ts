// D12b.8.5: the AgentMail adapter passes the same contract as Naelao Email, against a fake of AgentMail's API.
import { describe, expect, it } from "vitest";
import { runEmailProviderContract, type EmailProviderHarness } from "../../../email/src/provider-contract.js";
import type { EmailProviderSendResult } from "../../../email/src/provider.js";
import { createAgentMailEmailProvider, type EmailSendLedger } from "./email-provider-agentmail.js";

const SUPPRESSED = "contract-suppressed@example.invalid";

function ledger(): EmailSendLedger {
  const rows = new Map<string, EmailProviderSendResult | null>();
  return {
    async claim(key) {
      if (!rows.has(key)) { rows.set(key, null); return { state: "new" }; }
      const result = rows.get(key);
      return result ? { state: "done", result } : { state: "pending" };
    },
    async complete(key, result) { rows.set(key, result); },
    async release(key) { rows.delete(key); },
  };
}

function fake(fail: { status?: number } = {}) {
  const messages: Array<Record<string, unknown>> = [], drafts = new Map<string, Record<string, unknown>>(), transmitted: string[] = [];
  let next = 0;
  const transmit = (draft: Record<string, unknown>) => {
    const id = `msg_${++next}`;
    messages.push({ ...draft, inbox_id: "inbox-1", message_id: id, thread_id: `thr_${next}`, labels: ["sent"], timestamp: "2026-12-29T00:00:00Z", from: "bot@example.invalid" });
    transmitted.push(...(draft.to as string[]));
    return Response.json({ message_id: id, thread_id: `thr_${next}` });
  };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)), path = url.pathname.replace("/v0/inboxes/inbox-1", "");
    const sent = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    if (init?.method === "POST" && path === "/messages/send") return fail.status ? new Response("", { status: fail.status }) : transmit(sent!);
    if (path === "/drafts") { const id = `dr_${++next}`; drafts.set(id, sent!); return Response.json({ draft_id: id }); }
    const draft = /^\/drafts\/([^/]+)(\/send)?$/.exec(path);
    if (draft) return !drafts.has(draft[1]!) ? new Response("", { status: 404 }) : draft[2] ? transmit(drafts.get(draft[1]!)!) : Response.json(drafts.get(draft[1]!));
    if (path === "/messages") {
      const from = Number(url.searchParams.get("page_token") ?? 0), to = from + Number(url.searchParams.get("limit"));
      return Response.json({ count: messages.length, messages: messages.slice(from, to), ...(to < messages.length ? { next_page_token: String(to) } : {}) });
    }
    const one = messages.find(row => path === `/messages/${String(row.message_id)}`);
    return one ? Response.json(one) : new Response("", { status: 404 });
  }) as typeof fetch;
  const provider = createAgentMailEmailProvider({ apiKey: "am_test", inboxId: "inbox-1", ledger: ledger(), isSuppressed: async address => address === SUPPRESSED, fetcher });
  return { provider, transmitted };
}

runEmailProviderContract("agentmail", async (): Promise<EmailProviderHarness> => {
  const { provider, transmitted } = fake();
  return { provider, inboxId: "inbox-1", suppressedAddress: SUPPRESSED, unknownInboxId: "inbox-other", transmittedTo: () => transmitted };
});

describe("AgentMail adapter send outcomes", () => {
  const draft = { to: ["someone@example.invalid"], subject: "s", text: "t" };
  it("does not send again after an outcome it cannot know", async () => {
    const fail: { status?: number } = { status: 502 }, { provider, transmitted } = fake(fail);
    await expect(provider.sendMessage("inbox-1", draft, "k")).rejects.toMatchObject({ code: "unavailable" });
    delete fail.status;
    await expect(provider.sendMessage("inbox-1", draft, "k")).rejects.toMatchObject({ code: "unavailable" });
    expect(transmitted).toEqual([]);
  });
  it("may retry the same key after a refusal", async () => {
    const fail: { status?: number } = { status: 429 }, { provider, transmitted } = fake(fail);
    await expect(provider.sendMessage("inbox-1", draft, "k")).rejects.toMatchObject({ code: "rate_limited" });
    delete fail.status;
    await provider.sendMessage("inbox-1", draft, "k");
    expect(transmitted).toEqual(draft.to);
  });
});
