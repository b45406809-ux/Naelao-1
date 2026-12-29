import { describe, expect, it, vi } from "vitest";
import { isNaelaoAddress } from "./inbound.js";
import { hashEmailAddress } from "../channels/cloudflare-email.js";

const env = async (...issued: string[]) => {
  const hashes = new Set(await Promise.all(issued.map(hashEmailAddress)));
  return { PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...values: string[]) => ({ first: async () =>
    sql.includes("assistant_communication_identities") && values.some((v) => hashes.has(v)) ? { found: 1 } : null }) }) } } as never;
};

describe("D12b.8.5 the domain catch-all keeps the owner's mail", () => {
  it("knows an issued address, with or without a plus tag, and nothing else", async () => {
    const known = await env("bot-1@example.com");
    expect(await isNaelaoAddress("Bot-1@example.com", known)).toBe(true);
    expect(await isNaelaoAddress("bot-1+thread-9@example.com", known)).toBe(true);
    expect(await isNaelaoAddress("hello@example.com", known)).toBe(false);
  });
});

describe("D12b.8.5 email handler", () => {
  const send = async (to: string, extra: Record<string, unknown>) => {
    const { handleCloudflareEmail } = await import("../index.js");
    const message = { to, from: "a@b.example", rawSize: 1, forward: vi.fn(async () => undefined), setReject: vi.fn() };
    await handleCloudflareEmail(message as never, extra as never);
    return message;
  };

  it("passes other mail on, also when the lookup fails", async () => {
    for (const PLATFORM_DB of [(await env()) as unknown as { PLATFORM_DB: unknown }, { PLATFORM_DB: { prepare: () => { throw new Error("down"); } } }].map((e) => (e as { PLATFORM_DB: unknown }).PLATFORM_DB)) {
      const message = await send("hello@example.com", { PLATFORM_DB, MAIL_FORWARD_TO: "owner@example.net", EMAIL_INGRESS_DOMAIN: "example.com" });
      expect(message.forward).toHaveBeenCalledWith("owner@example.net");
      expect(message.setReject).not.toHaveBeenCalled();
    }
  });
});
