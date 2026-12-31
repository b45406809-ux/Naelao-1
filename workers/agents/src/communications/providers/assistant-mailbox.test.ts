// D12b.8.5: the assistant mailbox passes the shared EmailProvider contract, and every send is in the send ledger
// before the transport is called. Fake transport only; no mail leaves.
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { fixture, scope, incoming } from "../../../../../tests/fixtures/assistant-communications.js";
import { runEmailProviderContract } from "../../../../email/src/provider-contract.js";
import type { AgentsEnv } from "../../index.js";
import { ensureIdentity } from "../core.js";
import { receiveAssistantEmail } from "../inbound.js";
import { registerCommunicationRoutes } from "../routes.js";
import { createAssistantMailboxProvider } from "./assistant-mailbox.js";

const RECIPIENT = "contract-recipient@example.invalid";
const SUPPRESSED = "contract-suppressed@example.invalid";

async function setup(mode: "standing" | "approve" = "standing") {
  const f = fixture();
  const identity = await ensureIdentity(f.env, scope);
  identity.autonomy_json = JSON.stringify({ mode, recipients: [RECIPIENT, SUPPRESSED, "owner@example.com"], dailySendLimit: 20 });
  const transmitted: string[] = [];
  f.send.mockImplementation(async (input: unknown) => {
    const to = (input as { to: string }).to;
    if (to === SUPPRESSED) throw Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
    transmitted.push(to);
    return { messageId: `provider-${transmitted.length}` };
  });
  const provider = createAssistantMailboxProvider(f.env, scope, identity);
  const ledger = () => f.db.prepare("SELECT message_id,idempotency_key,status,provider_message_id,error_code FROM assistant_email_send_ledger ORDER BY rowid")
    .bind().all<Record<string, unknown>>().then(r => r.results);
  const draft = async (subject = "Hello") => (await provider.createDraft(identity.id, { to: [RECIPIENT], subject, text: "body" })).draftId;
  return { f, identity, provider, transmitted, ledger, draft };
}

runEmailProviderContract("assistant_mailbox", async () => {
  const { identity, provider, transmitted } = await setup();
  return { provider, inboxId: identity.id, suppressedAddress: SUPPRESSED, unknownInboxId: "aci_other", transmittedTo: () => transmitted };
});

describe("assistant mailbox send ledger", () => {
  it("records the send before the transport is called and settles it", async () => {
    const h = await setup(), id = await h.draft();
    let during: unknown;
    h.f.send.mockImplementation(async () => { during = await h.ledger(); return { messageId: "p1" }; });
    await h.provider.sendDraft(id, id);
    expect(during).toMatchObject([{ message_id: id, status: "dispatching" }]);
    expect(await h.ledger()).toMatchObject([{ status: "sent", provider_message_id: "p1" }]);
  });

  it("never repeats an unknown outcome, also when the message row is left sending", async () => {
    const h = await setup(), id = await h.draft();
    h.f.send.mockRejectedValue(new Error("lost response"));
    await expect(h.provider.sendDraft(id, id)).rejects.toMatchObject({ code: "unavailable", message: "send_reconciliation_required" });
    expect(await h.ledger()).toMatchObject([{ status: "unknown" }]);
    await h.f.db.prepare("UPDATE assistant_communication_messages SET status='approved' WHERE id=?").bind(id).run();
    await expect(h.provider.sendDraft(id, "another-key")).rejects.toThrow("send_reconciliation_required");
    expect(h.f.send).toHaveBeenCalledTimes(1);
  });

  it("returns the recorded receipt when the message row lost it", async () => {
    const h = await setup(), id = await h.draft();
    await h.provider.sendDraft(id, id);
    await h.f.db.prepare("UPDATE assistant_communication_messages SET status='sending',provider_result_id=NULL WHERE id=?").bind(id).run();
    await expect(h.provider.sendDraft(id, id)).resolves.toMatchObject({ providerMessageId: "provider-1" });
    expect(h.f.send).toHaveBeenCalledTimes(1);
  });

  it("refuses one key for two drafts and a different message under a used key", async () => {
    const h = await setup();
    const first = await h.draft("One"), second = await h.draft("Two");
    await h.provider.sendDraft(first, "k1");
    await expect(h.provider.sendDraft(second, "k1")).rejects.toThrow("idempotency_key_conflict");
    await h.provider.sendMessage(h.identity.id, { to: [RECIPIENT], subject: "A", text: "a" }, "k2");
    await expect(h.provider.sendMessage(h.identity.id, { to: [RECIPIENT], subject: "B", text: "b" }, "k2")).rejects.toThrow("idempotency_key_conflict");
    expect(h.f.send).toHaveBeenCalledTimes(2);
  });

  it("keeps the approval gate and writes nothing to the ledger when it refuses", async () => {
    const h = await setup("approve");
    await expect(h.provider.sendMessage(h.identity.id, { to: [RECIPIENT], subject: "A", text: "a" }, "k"))
      .rejects.toThrow("communication_approval_required");
    expect(h.f.send).not.toHaveBeenCalled();
    expect(await h.ledger()).toEqual([]);
  });

  it("sends nothing when the ledger cannot be written, and frees the draft", async () => {
    const h = await setup(), id = await h.draft();
    h.f.db.db.exec("ALTER TABLE assistant_email_send_ledger RENAME TO ledger_away");
    h.f.db.db.exec("CREATE VIEW assistant_email_send_ledger AS SELECT * FROM ledger_away");
    await expect(h.provider.sendDraft(id, id)).rejects.toThrow();
    expect(h.f.send).not.toHaveBeenCalled();
    expect((await h.f.db.prepare("SELECT status FROM assistant_communication_messages WHERE id=?").bind(id).first<{ status: string }>())?.status).toBe("draft");
  });

  it("threads a reply to an inbound message", async () => {
    const h = await setup();
    await receiveAssistantEmail(incoming(h.identity.email_address!), h.f.env);
    const inbound = (await h.provider.listMessages({ inboxId: h.identity.id })).items[0]!;
    const { draftId } = await h.provider.createDraft(h.identity.id, { to: ["owner@example.com"], subject: "Re: Hello", text: "ok", inReplyTo: inbound.id });
    await h.provider.sendDraft(draftId, draftId);
    expect(h.f.send.mock.calls[0]?.[0]).toMatchObject({ headers: { "In-Reply-To": "<message-1@example.com>", References: "<message-1@example.com>" } });
    await expect(h.provider.createDraft(h.identity.id, { to: [RECIPIENT], subject: "s", text: "t", inReplyTo: "nope" }))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("serves the bot's draft, send, inbox and read calls, and reconciliation reopens the ledger", async () => {
    const f = fixture(), identity = await ensureIdentity(f.env, scope);
    await f.db.prepare("UPDATE assistant_communication_identities SET autonomy_json=? WHERE id=?")
      .bind(JSON.stringify({ mode: "standing", recipients: [RECIPIENT], dailySendLimit: 20 }), identity.id).run();
    const app = new Hono<{ Bindings: AgentsEnv }>();
    registerCommunicationRoutes(app);
    const headers = {
      "content-type": "application/json", "x-naelao-tenant-id": scope.tenantId, "x-naelao-user-id": scope.userId,
      "x-naelao-role": scope.role, "x-naelao-internal-token": await mintInternalToken(f.env.PLATFORM_SECRET, scope.tenantId),
    };
    const call = async (action: string, args: Record<string, unknown>) => {
      const response = await app.request("/internal/assistant-communications", { method: "POST", headers, body: JSON.stringify({ action, spaceId: scope.spaceId, ...args }) }, f.env);
      return { status: response.status, json: await response.json() as Record<string, any> };
    };
    expect((await call("draft", { to: "not-an-address", subject: "s", text: "t" }))).toMatchObject({ status: 400, json: { error_code: "invalid_draft" } });
    const drafted = await call("draft", { to: RECIPIENT, subject: "Hello", text: "body" });
    expect(drafted.status).toBe(201);
    const id = drafted.json.id as string;
    f.send.mockRejectedValueOnce(new Error("lost response"));
    expect(await call("send", { id })).toMatchObject({ status: 409, json: { error_code: "send_reconciliation_required" } });
    // The bot cannot reconcile; the owner can, which reopens the draft for a new approved send.
    expect((await call("reconcile-send", { id, outcome: "not_sent", provider_checked: true })).status).toBe(403);
    const owner = async (body: Record<string, unknown>) => (await app.request("/spaces/space/assistant-communications",
      { method: "POST", headers, body: JSON.stringify(body) }, f.env)).json();
    expect(await owner({ action: "reconcile-send", id, outcome: "not_sent", provider_checked: true })).toEqual({ reconciled: true });
    expect(await call("send", { id })).toMatchObject({ status: 200, json: { sent: true, id } });
    expect(await call("send", { id })).toMatchObject({ status: 200, json: { sent: true, id, provider_message_id: "provider-id" } });
    expect(f.send).toHaveBeenCalledTimes(2);
    expect((await call("messages", { query: "Hell" })).json.data).toMatchObject([{ id, status: "sent", recipient: RECIPIENT, channel: "email" }]);
    expect(await call("message", { id })).toMatchObject({ status: 200, json: { message: { id }, body: { text: "body" }, untrusted: true } });
    expect((await call("message", { id: "missing" })).status).toBe(404);
  });
});
