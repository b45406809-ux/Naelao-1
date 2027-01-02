import type { RuntimeVault } from "@naelao/agent-sdk";
import { isSpaceNetworkEgressDenied, scanAndScrubEgress } from "@naelao/security";
import { ownKeyAllowed, spaceRequiresOwnKey } from "../shared/own-key.js";
import { auditModeEnabled, auditPayloadHash, withAuditGate } from "../shared/audit-gate.js";

/** What the platform key needs from the Worker environment. */
export type PlatformAudioEnv = Parameters<typeof withAuditGate>[0] & { OPENROUTER_API_KEY?: string; PLATFORM_DB: D1Database };

const OPENROUTER = "https://openrouter.ai/api/v1/";

/**
 * A voice call uses the Space's own OpenRouter key when it has one. Without one it runs on Naelao's key
 * (owner, 2026-12-29), as dictation does: every request is already reserved against the plan's limits
 * before it is sent, and only OpenRouter can receive the key.
 */
export function withPlatformAudioKey(own: RuntimeVault, env: PlatformAudioEnv, scope: { tenantId: string; spaceId: string; runId: string }): RuntimeVault {
  let platform = false;
  return Object.freeze({
    async fetchWithAuth(url: string, init: Parameters<RuntimeVault["fetchWithAuth"]>[1]): Promise<Response> {
      // On Free a saved key is not used: the call runs like a Space without one.
      if (!platform && !await ownKeyAllowed(env.PLATFORM_DB, scope.tenantId, scope.spaceId)) {
        if (await spaceRequiresOwnKey(env.PLATFORM_DB, scope.tenantId, scope.spaceId)) throw new Error("own_key_plan_required");
        if (!env.OPENROUTER_API_KEY) throw new Error("voice_key_unavailable");
        platform = true;
      }
      if (!platform) {
        try { return await own.fetchWithAuth(url, init); }
        catch (error) {
          if (!env.OPENROUTER_API_KEY || !/\(404\).*Credential not found/.test(String((error as Error).message))) throw error;
          if (await spaceRequiresOwnKey(env.PLATFORM_DB, scope.tenantId, scope.spaceId)) throw new Error("own_openrouter_key_missing");
          platform = true; // The Space has no key: nothing was sent.
        }
      }
      if (!url.startsWith(OPENROUTER)) throw new Error("platform_audio_destination_denied");
      if (await isSpaceNetworkEgressDenied(env.PLATFORM_DB, scope.spaceId)) throw new Error("air_gap_egress_denied");
      const request = init as { method?: string; headers?: Record<string, string>; body?: unknown; signal?: AbortSignal };
      scanAndScrubEgress({ url, headers: request.headers ?? {}, body: request.body ?? null }, "block");
      const body = request.body === undefined ? undefined : typeof request.body === "string" ? request.body : JSON.stringify(request.body);
      const send = () => fetch(url, {
        method: request.method ?? (body === undefined ? "GET" : "POST"),
        headers: { ...request.headers, authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
        ...(body === undefined ? {} : { body }), redirect: "manual", signal: request.signal ?? AbortSignal.timeout(55_000),
      });
      let response: Response;
      if (body !== undefined && auditModeEnabled(env)) {
        const sent = JSON.parse(body) as { model: string; input_audio?: { data: string } };
        const speech = url.endsWith("/audio/speech");
        response = await withAuditGate(env, {
          runId: scope.runId, kind: `${speech ? "tts" : "stt"}:${sent.model}`, model: sent.model, payloadHash: await auditPayloadHash(body),
          ...(sent.input_audio ? { sttSeconds: Math.max(1, Math.ceil(sent.input_audio.data.length * 0.75 / 32_000)) } : {}),
        }, send);
      } else response = await send();
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Platform audio request failed (${response.status})`);
      }
      return response;
    },
  }) as RuntimeVault;
}
