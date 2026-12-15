import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import type { ModalHostProvider } from "./host.js";
import { createModalHostServer, readModalHostConfig } from "./server.js";

const pinned = `registry.example/sandbox@sha256:${"a".repeat(64)}`;
const enabledEnv = {
  MODAL_HOST_ENABLED: "true", MODAL_BETA_ACCEPTED: "true", MODAL_PRIVATE_GRPC_API_ACCEPTED: "true",
  PLATFORM_SECRET: "synthetic-platform-secret", MODAL_SANDBOX_IMAGE: pinned, MODAL_SANDBOX_APP: "naelao-sandboxes",
  MODAL_ALLOWED_REGIONS: "us-east-1, eu-west-1", MODAL_ALLOWED_GPUS: "L4", MODAL_MAX_CPU: "8", MODAL_MAX_MEMORY_MB: "32768",
  MODAL_MAX_TIMEOUT_SECONDS: "3600", MODAL_TOKEN_ID: "synthetic-token-id", MODAL_TOKEN_SECRET: "synthetic-token-secret",
} satisfies NodeJS.ProcessEnv;

describe("Modal host startup configuration", () => {
  it("reads a fully gated, digest-pinned configuration", () => {
    expect(readModalHostConfig(enabledEnv)).toMatchObject({ enabled: true, betaAccepted: true, privateGrpcAccepted: true,
      image: pinned, appName: "naelao-sandboxes", allowedRegions: ["us-east-1", "eu-west-1"], allowedGpus: ["L4"],
      maxCpu: 8, maxMemoryMb: 32768, maxTimeoutSeconds: 3600 });
  });

  it("starts disabled without validating provider settings while any gate is off", () => {
    for (const gate of ["MODAL_HOST_ENABLED", "MODAL_BETA_ACCEPTED", "MODAL_PRIVATE_GRPC_API_ACCEPTED"] as const) {
      const config = readModalHostConfig({ ...enabledEnv, [gate]: "yes", MODAL_SANDBOX_IMAGE: "alpine:latest", MODAL_TOKEN_SECRET: "" });
      expect(config.enabled && config.betaAccepted && config.privateGrpcAccepted).toBe(false);
    }
  });

  it.each([
    { name: "a tag-only image", patch: { MODAL_SANDBOX_IMAGE: "registry.example/sandbox:latest" } },
    { name: "an image with an upper-case digest", patch: { MODAL_SANDBOX_IMAGE: `registry.example/sandbox@sha256:${"A".repeat(64)}` } },
    { name: "a missing platform secret", patch: { PLATFORM_SECRET: " " } },
    { name: "a missing app name", patch: { MODAL_SANDBOX_APP: "" } },
    { name: "no allowed regions", patch: { MODAL_ALLOWED_REGIONS: " , " } },
    { name: "a malformed region", patch: { MODAL_ALLOWED_REGIONS: "us_east_1" } },
    { name: "no allowed GPUs", patch: { MODAL_ALLOWED_GPUS: "" } },
    { name: "a malformed GPU", patch: { MODAL_ALLOWED_GPUS: "L4 x2" } },
    { name: "no CPU limit", patch: { MODAL_MAX_CPU: "0" } },
    { name: "a non-numeric CPU limit", patch: { MODAL_MAX_CPU: "lots" } },
    { name: "a CPU limit above 128", patch: { MODAL_MAX_CPU: "129" } },
    { name: "a memory limit below 128 MB", patch: { MODAL_MAX_MEMORY_MB: "64" } },
    { name: "a non-integer memory limit", patch: { MODAL_MAX_MEMORY_MB: "1024.5" } },
    { name: "a timeout limit above one hour", patch: { MODAL_MAX_TIMEOUT_SECONDS: "3601" } },
  ])("refuses to start with $name", ({ patch }) => {
    expect(() => readModalHostConfig({ ...enabledEnv, ...patch })).toThrow("modal_host_configuration_invalid");
  });

  it.each(["MODAL_TOKEN_ID", "MODAL_TOKEN_SECRET"] as const)("refuses to start enabled without %s", (name) => {
    expect(() => readModalHostConfig({ ...enabledEnv, [name]: " " })).toThrow("modal_provider_credentials_unavailable");
  });
});

describe("Modal host HTTP server", () => {
  async function withServer<T>(run: (port: number, provider: ModalHostProvider) => Promise<T>): Promise<T> {
    const provider: ModalHostProvider = { findByName: vi.fn(), create: vi.fn(), inspect: vi.fn(), terminate: vi.fn() };
    const server = createModalHostServer(enabledEnv, provider);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try { return await run((server.address() as AddressInfo).port, provider); }
    finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  }
  const send = (port: number, method: string, path: string, body?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, method, path, headers: body === undefined ? {} : { "content-type": "application/json" } }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });

  it("refuses a request body above 16 KiB at the HTTP layer before the handler or provider", async () => {
    await withServer(async (port, provider) => {
      const response = await send(port, "POST", "/v1/sandboxes", "x".repeat(16 * 1024 + 1));
      expect(response.status).toBe(413);
      expect(JSON.parse(response.body)).toEqual({ error_code: "request_too_large" });
      expect(provider.findByName).not.toHaveBeenCalled();
      expect(provider.create).not.toHaveBeenCalled();
    });
  });

  it("serves public health and refuses unsigned sandbox requests without provider effects", async () => {
    await withServer(async (port, provider) => {
      const health = await send(port, "GET", "/health");
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toEqual({ service: "modal-host", enabled: true });
      const unsigned = await send(port, "POST", "/v1/sandboxes", "{}");
      expect(unsigned.status).toBe(403);
      expect(provider.findByName).not.toHaveBeenCalled();
    });
  });
});
