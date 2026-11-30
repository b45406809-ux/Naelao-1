import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "../../workers/spaces/src/index.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

describe("D-029 stream ticket role contract", () => {
  it("does not issue an unusable stream ticket to a platform JWT caller", async () => {
    const kv = new Map<string, string>();
    const env = {
      PLATFORM_SECRET: "test-secret", PLATFORM_DB: createFakeD1([]),
      NAELAO_CONFIG_KV: {
        get: async (key: string) => kv.get(key) ?? null,
        put: async (key: string, value: string) => { kv.set(key, value); },
        delete: async (key: string) => { kv.delete(key); },
      },
    };
    const response = await spacesWorker.fetch(new Request("https://spaces/spaces/space-1/sessions/stream-ticket", {
      method: "POST",
      headers: {
        "x-naelao-tenant-id": "tenant-1",
        "x-naelao-user-id": "owner-1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-1"),
      },
    }), env as never, execCtx);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error_code: "product_session_required" });
    expect(kv.size).toBe(0);
  });
});
