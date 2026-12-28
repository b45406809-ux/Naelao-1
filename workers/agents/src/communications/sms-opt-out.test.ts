// D12.M5.4: STOP, then a reply attempt, is blocked; START lifts it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture, scope } from "../../../../tests/fixtures/assistant-communications.js";
import { ensureIdentity, storeBody } from "./core.js";
import { defaultPhonePolicy, type AssistantPhoneBinding } from "./phones.js";
import { applySmsKeyword, smsKeyword } from "./sms-opt-out.js";
import { sendApprovedTelnyxSms } from "./telnyx-send.js";

afterEach(() => vi.unstubAllGlobals());

describe("SMS opt-out", () => {
  it("reads only a whole-message keyword", () => {
    for (const text of ["STOP", " stop. ", "Unsubscribe", "cancel", "END", "quit!"]) expect(smsKeyword(text), text).toBe("stop");
    expect(smsKeyword("start")).toBe("start");
    for (const text of ["please stop by at 5", "cancel my order", "HELP", ""]) expect(smsKeyword(text), text).toBeNull();
  });

  it("never calls the carrier for a number that texted STOP, until START", async () => {
    const f = fixture(), identity = await ensureIdentity(f.env, scope);
    f.fetch.mockImplementation(async (r: Request) => r.url.includes("assistant-access") ? Response.json({ effective_role: "owner" }) : Response.json({ preferences: { enabled: { phone: true, email: true } } }));
    f.env.CREDENTIALS_WORKER = { fetch: vi.fn(async () => Response.json({ value: JSON.stringify({ apiKey: "test-api-key-123456", publicKey: btoa("x".repeat(32)), verifiedNumberId: "12345", verifiedPhoneNumber: "+14155550100" }) })) } as unknown as Fetcher;
    await f.db.prepare("INSERT INTO assistant_phone_bindings(id,identity_id,purpose,payer,provider,provider_account_sid,provider_number_sid,phone_number,policy_json,status) VALUES(?,?,'assistant','byo','telnyx','account','12345','+14155550100',?,'active')")
      .bind("binding-1", identity.id, JSON.stringify(defaultPhonePolicy)).run();
    const binding = (await f.db.prepare("SELECT * FROM assistant_phone_bindings WHERE id='binding-1'").first<AssistantPhoneBinding>())!;
    const draft = async (id: string) => {
      const key = await storeBody(f.env, identity, id, { text: "Hello" });
      await f.db.prepare("INSERT INTO assistant_phone_actions(id,binding_id,actor_id,kind,recipient,body_key,status) VALUES(?,'binding-1','user','sms','+14155550101',?,'approved')").bind(id, key).run();
    };
    const provider = vi.fn(async () => Response.json({ data: { id: "message-1" } }));
    vi.stubGlobal("fetch", provider);

    await applySmsKeyword(f.env.PLATFORM_DB, "+14155550100", "+14155550101", "stop");
    await draft("blocked");
    await expect(sendApprovedTelnyxSms(f.env, identity, binding, "blocked", scope)).rejects.toThrow("sms_recipient_opted_out");
    expect(provider).not.toHaveBeenCalled();

    await applySmsKeyword(f.env.PLATFORM_DB, "+14155550100", "+14155550101", "start");
    await draft("allowed");
    await expect(sendApprovedTelnyxSms(f.env, identity, binding, "allowed", scope)).resolves.toMatchObject({ status: "sent" });
  });
});
