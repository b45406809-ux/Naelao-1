import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveWakeContext } from "./index.js";

function envFor(first: unknown) {
  return {
    PLATFORM_DB: {
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({ first: vi.fn(async () => first) })),
      })),
    },
  } as never;
}

describe("scheduled wake compliance policy", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("fails closed when the space row is unavailable", async () => {
    await expect(resolveWakeContext(envFor(null), "space-1", "tenant-1")).resolves.toMatchObject({ airGappedOnly: true });
  });

  it("fails closed when stored policy JSON is malformed", async () => {
    await expect(resolveWakeContext(envFor({ name: "Acme", config_json: "{" }), "space-1", "tenant-1"))
      .resolves.toMatchObject({ airGappedOnly: true });
  });

  it("preserves an explicit non-air-gapped policy", async () => {
    await expect(resolveWakeContext(envFor({ name: "Acme", config_json: '{"compliance":{"airGappedOnly":false}}' }), "space-1", "tenant-1"))
      .resolves.toMatchObject({ airGappedOnly: false });
  });

  it("preserves an explicitly selected OpenRouter model instead of silently falling back to platform cloud", async () => {
    // The list of hosts that keep nothing cannot be read here, so the choice is left as it is.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const result = await resolveWakeContext(envFor({ name: "Acme", config_json: JSON.stringify({
      productConfig: { modelConfig: { model: "openrouter/vendor/model" } }, compliance: { airGappedOnly: false },
    }) }), "space-1", "tenant-1");
    expect(result).toMatchObject({ model: "openrouter/vendor/model", airGappedOnly: false });
    // No credential binding means no candidate evidence; the downstream reasoner must refuse
    // inference rather than using the platform default.
    expect(result.openRouterCapabilityEvidence).toBeUndefined();
  });

  it("does not resolve cloud model metadata for an air-gapped Space", async () => {
    const result = await resolveWakeContext(envFor({ name: "Private", config_json: JSON.stringify({
      productConfig: { modelConfig: { model: "openrouter/vendor/model" } }, compliance: { airGappedOnly: true },
    }) }), "space-1", "tenant-1");
    expect(result).toMatchObject({ model: "openrouter/vendor/model", airGappedOnly: true });
    expect(result.openRouterCapabilityEvidence).toBeUndefined();
  });

  it("uses a connected channel's built-in model override", async () => {
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn(() => ({ first: vi.fn(async () => sql.includes("channel_links")
          ? { model_override: "openrouter/anthropic/claude-haiku-5.5" }
          : { name: "Acme", config_json: '{"compliance":{"airGappedOnly":false}}' }) })),
      })),
    };
    await expect(resolveWakeContext({ PLATFORM_DB: db } as never, "space-1", "tenant-1", "slack"))
      .resolves.toMatchObject({ model: "openrouter/anthropic/claude-haiku-5.5", airGappedOnly: false });
  });

  it("fails closed on a stale or corrupted channel model override", async () => {
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn(() => ({ first: vi.fn(async () => sql.includes("channel_links")
          ? { model_override: "retired/provider-model" }
          : { name: "Acme", config_json: '{"compliance":{"airGappedOnly":false}}' }) })),
      })),
    };
    await expect(resolveWakeContext({ PLATFORM_DB: db } as never, "space-1", "tenant-1", "slack"))
      .resolves.toMatchObject({ model: "retired/provider-model", airGappedOnly: true });
  });
});
