import { describe, expect, it } from "vitest";
import { NonceStoreDO, takeNonce, type ReplayEnv } from "./nonce-store.js";

function namespace(seen = new Set<string>()): DurableObjectNamespace {
  return {
    idFromName: (name: string) => name,
    get: () => ({ fetch: async (_url: string, init: { body: string }) => {
      const replayed = seen.has(init.body);
      seen.add(init.body);
      return new Response(replayed ? "replayed" : "fresh");
    } }),
  } as unknown as DurableObjectNamespace;
}
const token = `t=1,n=${"ab".repeat(16)},v2=${"0".repeat(64)}`;
const request = () => new Request("https://x/internal/y", { method: "POST" });

describe("a single-use internal token nonce", () => {
  it("is refused the second time it reaches the same worker, when the worker rejects replays", async () => {
    const env: ReplayEnv = { INTERNAL_NONCES: namespace(), INTERNAL_TOKEN_REPLAY: "reject", INTERNAL_RECEIVER: "agents" };
    expect(await takeNonce(request(), token, env)).toBe(true);
    expect(await takeNonce(request(), token, env)).toBe(false);
  });

  it("is only recorded while the worker is in log mode", async () => {
    const env: ReplayEnv = { INTERNAL_NONCES: namespace(), INTERNAL_TOKEN_REPLAY: "log" };
    expect(await takeNonce(request(), token, env)).toBe(true);
    expect(await takeNonce(request(), token, env)).toBe(true);
  });

  it("counts once per receiving worker and once per request object", async () => {
    const shared = namespace();
    const env = (receiver: string): ReplayEnv => ({ INTERNAL_NONCES: shared, INTERNAL_TOKEN_REPLAY: "reject", INTERNAL_RECEIVER: receiver });
    const same = request();
    expect(await takeNonce(same, token, env("agents"))).toBe(true);
    expect(await takeNonce(same, token, env("agents"))).toBe(true);
    expect(await takeNonce(request(), token, env("spaces"))).toBe(true);
  });

  it("lets the request through when the store cannot be reached, and checks nothing without the binding", async () => {
    const broken = { idFromName: () => "a", get: () => ({ fetch: async () => { throw new Error("down"); } }) } as unknown as DurableObjectNamespace;
    expect(await takeNonce(request(), token, { INTERNAL_NONCES: broken, INTERNAL_TOKEN_REPLAY: "reject" })).toBe(true);
    expect(await takeNonce(request(), token, {})).toBe(true);
    expect(await takeNonce(request(), token)).toBe(true);
  });

  it("stores a key once", async () => {
    const rows = new Set<string>();
    let alarm: number | null = null;
    const state = { storage: {
      sql: { exec: (query: string, key?: string) => ({ toArray: () => {
        if (!query.startsWith("INSERT") || rows.has(key!)) return [];
        rows.add(key!);
        return [{ key }];
      } }) },
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => { alarm = at; },
    } } as unknown as DurableObjectState;
    const store = new NonceStoreDO(state);
    const take = async () => (await store.fetch(new Request("https://nonce/take", { method: "POST", body: "agents:n1" }))).text();
    expect(await take()).toBe("fresh");
    expect(await take()).toBe("replayed");
    expect(alarm).not.toBeNull();
  });
});
