import { afterEach, describe, expect, it, vi } from "vitest";
import { withPlatformAudioKey } from "./platform-audio-key.js";

const URL_ = "https://openrouter.ai/api/v1/audio/transcriptions";
const env = (config = "{}", key: string | undefined = "platform-key", plan = "pro") => ({
  OPENROUTER_API_KEY: key,
  PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ config_json: config, plan_tier: plan }) }) }) },
}) as never;
const noKey = () => ({ fetchWithAuth: vi.fn(async () => { throw new Error('Vault egress failed (404): {"error_code":"not_found","message":"Credential not found"}'); }) });
const init = { credentialName: "llm_byok_active::openrouter", method: "POST", body: { model: "m", input_audio: { data: "AAAA" } } } as never;
const scope = { tenantId: "t", spaceId: "s", runId: "voice-1" };

describe("who pays for a voice call", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses the Space's own key when it has one", async () => {
    const platform = vi.fn(); vi.stubGlobal("fetch", platform);
    const own = { fetchWithAuth: vi.fn(async () => new Response("own")) };
    expect(await (await withPlatformAudioKey(own as never, env(), scope).fetchWithAuth(URL_, init)).text()).toBe("own");
    expect(platform).not.toHaveBeenCalled();
  });
  it("does not use a saved key on Free, and stops when the setting asks for it", async () => {
    const platform = vi.fn(async () => new Response("platform")); vi.stubGlobal("fetch", platform);
    const own = { fetchWithAuth: vi.fn(async () => new Response("own")) };
    expect(await (await withPlatformAudioKey(own as never, env("{}", "platform-key", "free"), scope).fetchWithAuth(URL_, init)).text()).toBe("platform");
    const on = JSON.stringify({ productConfig: { modelConfig: { useOwnOpenRouterKey: true } } });
    await expect(withPlatformAudioKey(own as never, env(on, "platform-key", "free"), scope).fetchWithAuth(URL_, init)).rejects.toThrow("own_key_plan_required");
    expect(own.fetchWithAuth).not.toHaveBeenCalled();
  });
  it("uses Naelao's key when the Space has none, and asks the vault only once", async () => {
    const platform = vi.fn(async (_url: string, _init: RequestInit) => new Response("platform")); vi.stubGlobal("fetch", platform);
    const own = noKey(), vault = withPlatformAudioKey(own as never, env(), scope);
    await vault.fetchWithAuth(URL_, init); await vault.fetchWithAuth(URL_, init);
    expect(own.fetchWithAuth).toHaveBeenCalledTimes(1);
    expect((platform.mock.calls[0]![1].headers as Record<string, string>).authorization).toBe("Bearer platform-key");
    await expect(vault.fetchWithAuth("https://example.com/x", init)).rejects.toThrow("platform_audio_destination_denied");
    expect(platform).toHaveBeenCalledTimes(2);
  });
  it("sends nothing for an air-gapped Space, another vault refusal, or a deployment without a key", async () => {
    const platform = vi.fn(); vi.stubGlobal("fetch", platform);
    await expect(withPlatformAudioKey(noKey() as never, env('{"compliance":{"airGappedOnly":true}}'), scope).fetchWithAuth(URL_, init)).rejects.toThrow("air_gap_egress_denied");
    const refused = { fetchWithAuth: async () => { throw new Error("Vault egress failed (403): denied"); } };
    await expect(withPlatformAudioKey(refused as never, env(), scope).fetchWithAuth(URL_, init)).rejects.toThrow("403");
    await expect(withPlatformAudioKey(noKey() as never, env("{}", ""), scope).fetchWithAuth(URL_, init)).rejects.toThrow("404");
    expect(platform).not.toHaveBeenCalled();
  });
});
