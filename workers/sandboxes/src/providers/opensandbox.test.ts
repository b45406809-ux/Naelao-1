import { describe, expect, it, vi } from "vitest";
import type { ComputerConfig } from "@naelao/sandboxes-core";
import { OpenSandboxProvider } from "./opensandbox.js";

const computer: ComputerConfig = {
  id: "computer-a", scope: { tenantId: "tenant-a", ownerId: "owner-a" }, templateId: "node", templateVersion: "1",
  ownership: "customer_owned", filesystemId: "filesystem-a", filesystemMode: "snapshot_diff", providerPreference: "opensandbox",
  state: "configured", resources: { cpu: 2, memoryMiB: 4096, diskGiB: 10 }, idleTimeoutSeconds: 900, allocationGeneration: 3,
};

describe("OpenSandbox provider adapter", () => {
  it("requires a credentialed HTTPS control plane", () => {
    expect(() => new OpenSandboxProvider({ baseUrl: "http://sandbox.example", apiKey: "key", template: "node" })).toThrow("opensandbox_https_endpoint_and_key_required");
    expect(() => new OpenSandboxProvider({ baseUrl: "https://sandbox.example", apiKey: "", template: "node" })).toThrow("opensandbox_https_endpoint_and_key_required");
    expect(() => new OpenSandboxProvider({ baseUrl: "https://user:pass@sandbox.example", apiKey: "key", template: "node" })).toThrow("opensandbox_https_endpoint_and_key_required");
    expect(() => new OpenSandboxProvider({ baseUrl: "https://sandbox.example?token=bad", apiKey: "key", template: "node" })).toThrow("opensandbox_https_endpoint_and_key_required");
  });

  it("uses the API key, fixed API path and idempotency key for allocation", async () => {
    const fetcher = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => Response.json({ id: "sbx-1" }, { status: 201 }));
    const provider = new OpenSandboxProvider({ baseUrl: "https://sandbox.example", apiKey: "secret", template: "node@1" }, fetcher as typeof fetch);
    const allocation = await provider.allocate(computer, "operation-a");
    expect(allocation).toMatchObject({ provider: "opensandbox", externalId: "sbx-1", generation: 3, endpoint: "https://sandbox.example" });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://sandbox.example/v1/sandboxes");
    expect(new Headers(init?.headers).get("OPEN-SANDBOX-API-KEY")).toBe("secret");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("operation-a");
    expect(JSON.parse(String(init?.body))).toMatchObject({ template: "node@1", metadata: { computer_id: "computer-a" }, expires_in: 3600 });
  });

  it("inspects and deletes by encoded sandbox id and treats provider 404 as already deleted", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      if (init?.method === "GET") return Response.json({ status: "paused" });
      return new Response("", { status: 404 });
    });
    const provider = new OpenSandboxProvider({ baseUrl: "https://sandbox.example", apiKey: "secret", template: "node" }, fetcher as typeof fetch);
    const allocation = { provider: "opensandbox" as const, externalId: "sbx/one", generation: 1 };
    expect(await provider.inspect(allocation)).toEqual({ state: "sleeping", healthy: false });
    await expect(provider.destroy(allocation)).rejects.toThrow("opensandbox_http_404");
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      "GET https://sandbox.example/v1/sandboxes/sbx%2Fone", "DELETE https://sandbox.example/v1/sandboxes/sbx%2Fone",
    ]);
  });

  it("fails closed for unverified execution and oversized or malformed provider responses", async () => {
    const fetcher = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response("x".repeat(1024 * 1024 + 1)));
    const provider = new OpenSandboxProvider({ baseUrl: "https://sandbox.example", apiKey: "secret", template: "node" }, fetcher as typeof fetch);
    await expect(provider.invoke({} as never)).rejects.toThrow("opensandbox_runtime_endpoint_unverified");
    await expect(provider.allocate(computer, "operation-a")).rejects.toThrow("opensandbox_response_too_large");
    fetcher.mockImplementationOnce(async () => new Response("{"));
    await expect(provider.allocate(computer, "operation-b")).rejects.toThrow("opensandbox_invalid_json");
  });
});
