// D12.M1.1: Discord's signed PING is answered; an unsigned one is not.
import { describe, expect, it } from "vitest";
import app from "../index.js";
import type { AgentsEnv } from "../index.js";

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

describe("Discord PING", () => {
  it("answers {type:1} only when the Ed25519 signature is good", async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
    const publicKey = hex(await crypto.subtle.exportKey("raw", keys.publicKey) as ArrayBuffer);
    const env = {
      ENVIRONMENT: "test", PLATFORM_SECRET: "secret",
      PLATFORM_DB: { prepare: () => ({ bind: () => ({
        first: async () => ({ tenant_id: "t", status: "active", config_json: null, enabled: 1 }),
        all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 1 } }),
      }) }) } as unknown as D1Database,
      CREDENTIALS_WORKER: { fetch: async () => Response.json({ value: publicKey }) },
    } as unknown as AgentsEnv;
    const body = JSON.stringify({ type: 1 }), timestamp = String(Math.floor(Date.now() / 1000));
    const signature = hex(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode(timestamp + body)));
    const ping = (sig: string) => app.fetch(new Request("https://agents.naelao.com/channels/discord/inbound/space-a", {
      method: "POST", headers: { "content-type": "application/json", "x-signature-ed25519": sig, "x-signature-timestamp": timestamp }, body,
    }), env);

    const ok = await ping(signature);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ type: 1 });
    expect((await ping("0".repeat(128))).status).toBe(401);
  });
});
