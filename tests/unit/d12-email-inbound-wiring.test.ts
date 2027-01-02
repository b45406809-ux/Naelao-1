import { describe, it, expect, vi } from "vitest";
import { ensureIdentity } from "../../workers/agents/src/communications/core.js";
import { receiveAssistantEmail } from "../../workers/agents/src/communications/inbound.js";
import { fixture, scope } from "../fixtures/assistant-communications.js";

// D12b.8.1-3 wiring: the agents email→chat path must apply the loop guard, read the receiver's
// Authentication-Results verdicts, and hand the bot only the new text of a reply (quote stripping).

function mail(to: string, opts: {
  id?: string; subject?: string; text?: string; from?: string; headers?: Record<string, string>; inReplyTo?: string;
} = {}): ForwardableEmailMessage {
  const from = opts.from ?? "owner@example.com";
  const id = opts.id ?? "message-1";
  const extra = opts.inReplyTo ? `In-Reply-To: ${opts.inReplyTo}\r\n` : "";
  const text = opts.text ?? "Do this task";
  const headers = new Headers(opts.headers ?? {});
  headers.set("from", from);
  if (opts.inReplyTo) headers.set("in-reply-to", opts.inReplyTo);
  return {
    to,
    rawSize: 100,
    headers,
    setReject: vi.fn(),
    raw: new Blob([
      `From: ${from}\r\nTo: ${to}\r\nSubject: ${opts.subject ?? "Hello"}\r\nMessage-ID: <${id}@example.com>\r\n${extra}Content-Type: text/plain\r\n\r\n${text}`,
    ]).stream(),
  } as unknown as ForwardableEmailMessage;
}

describe("D12b email inbound wiring", () => {
  it("does not wake the bot for an auto-generated message (RFC 3834 Auto-Submitted)", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!, { headers: { "Auto-Submitted": "auto-replied" } }), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).not.toHaveBeenCalled();
  });

  it("does not wake the bot for a message from a system sender (mailer-daemon)", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!, { from: "mailer-daemon@example.com" }), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).not.toHaveBeenCalled();
  });

  it("stops waking the bot once the thread has used its hourly bot-reply budget", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await f.db.prepare(
      "INSERT INTO assistant_communication_messages(id,identity_id,provider_message_id,direction,sender,recipient,subject,thread_id,status,body_key) VALUES('parent',?,'<parent@example.com>','inbound','owner@example.com',?,'Hello','thread-x','received','k-parent')"
    ).bind(identity.id, identity.email_address!).run();
    for (let i = 0; i < 3; i++) {
      await f.db.prepare(
        "INSERT INTO assistant_communication_messages(id,identity_id,direction,sender,recipient,subject,thread_id,status,body_key) VALUES(?,?,'outbound','assistant','owner@example.com','Re: Hello','thread-x','sent','k-out')"
      ).bind(`bot-${i}`, identity.id).run();
    }
    await receiveAssistantEmail(mail(identity.email_address!, { id: "message-2", inReplyTo: "<parent@example.com>" }), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).not.toHaveBeenCalled();
  });

  it("exposes DMARC-verified sender status to the bot envelope without raising its trust level", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!, {
      headers: { "Authentication-Results": "mx.cloudflare.net; spf=pass smtp.mailfrom=example.com; dkim=pass; dmarc=pass header.from=example.com" },
    }), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ senderVerified: true, trustLevel: "unverified" }),
    }));
  });

  it("treats a sender without an Authentication-Results verdict as unverified", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ senderVerified: false }),
    }));
  });

  it("does not believe a verdict signed with another server's name", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!, {
      headers: { "Authentication-Results": "mx.attacker.example; dmarc=pass header.from=example.com" },
    }), f.env);
    expect(f.env.CHANNEL_SESSIONS?.send).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ senderVerified: false }),
    }));
  });

  it("gives the bot only the new text of a reply, without quoted history", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    await receiveAssistantEmail(mail(identity.email_address!, {
      text: "Yes, please go ahead.\n\nOn Mon, Dec 14, 2026, Bot wrote:\n> Earlier question about the QUOTED-HISTORY",
    }), f.env);
    const sent = (f.env.CHANNEL_SESSIONS?.send as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as { content: string };
    expect(sent.content).toContain("Yes, please go ahead.");
    expect(sent.content).not.toContain("QUOTED-HISTORY");
  });

  // D35.07: mail with other people on it is a group.
  it("runs no owner command and keeps its own conversation when other people are on the mail", async () => {
    const f = fixture();
    const identity = await ensureIdentity(f.env, scope);
    const raw = (to: string, id: string) => ({ ...mail(identity.email_address!, { id }), raw: new Blob([
      `From: owner@example.com\r\nTo: ${to}\r\nSubject: Hello\r\nMessage-ID: <${id}@example.com>\r\nContent-Type: text/plain\r\n\r\nHi`]).stream() }) as unknown as ForwardableEmailMessage;
    await receiveAssistantEmail(raw(`${identity.email_address}, guest@example.net`, "group-1"), f.env);
    await receiveAssistantEmail(raw(identity.email_address!, "alone-1"), f.env);
    const sent = (f.env.CHANNEL_SESSIONS?.send as unknown as ReturnType<typeof vi.fn>).mock.calls.map((call) => (call[0] as { end_user_id: string }).end_user_id);
    expect(sent[0]).toMatch(/^group:/);
    expect(sent[1]).toBe("owner@example.com");
  });
});
