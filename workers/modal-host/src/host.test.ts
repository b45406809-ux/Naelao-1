import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createModalHostHandler, type ModalHostConfig, type ModalHostProvider, type ModalHostScope, type ModalHostSpec } from "./host.js";

const secret = "host-boundary-test-secret-0000000000000000";
const now = 1_794_600_000_000;
const scope: ModalHostScope = { tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a" };
const spec: ModalHostSpec = { image: `registry.example/sandbox@sha256:${"a".repeat(64)}`, cpu: 2,
  memoryMb: 8192, region: "us-east-1", timeoutSeconds: 300, gpu: "L4" };
const config: ModalHostConfig = { enabled: true, betaAccepted: true, privateGrpcAccepted: true, platformSecret: secret,
  image: spec.image, allowedRegions: ["us-east-1"], allowedGpus: ["L4"], maxCpu: 8, maxMemoryMb: 32_768, maxTimeoutSeconds: 3600 };

function headers(overrides: Record<string, string> = {}): Headers {
  const timestamp = String(now);
  const signature = createHmac("sha256", secret).update(`internal:${scope.tenantId}:${timestamp}`).digest("hex");
  return new Headers({ "content-type": "application/json", "x-naelao-tenant-id": scope.tenantId,
    "x-naelao-internal-token": `t=${timestamp},v1=${signature}`, "x-naelao-operation-id": "modal:operation-1",
    "x-naelao-space-id": scope.spaceId, "x-naelao-project-id": scope.projectId,
    "idempotency-key": "create-1", ...overrides });
}
function request(method: string, path: string, body?: unknown, requestHeaders = headers()): Request {
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  const timestamp = String(now);
  const requestUrl = new URL(`http://modal-host${path}`);
  const bodyHash = createHash("sha256").update(bodyText).digest("hex");
  const payload = JSON.stringify(["modal-request-v1", timestamp, method, requestUrl.pathname + requestUrl.search,
    requestHeaders.get("x-naelao-tenant-id"), requestHeaders.get("x-naelao-space-id"), requestHeaders.get("x-naelao-project-id"),
    requestHeaders.get("x-naelao-operation-id"), requestHeaders.get("idempotency-key"), bodyHash]);
  const requestSignature = createHmac("sha256", secret).update(payload).digest("hex");
  const signedHeaders = new Headers(requestHeaders);
  if (!signedHeaders.has("x-naelao-modal-request-signature"))
    signedHeaders.set("x-naelao-modal-request-signature", `t=${timestamp},v1=${requestSignature}`);
  return new Request(`http://modal-host${path}`, { method, headers: signedHeaders,
    ...(body === undefined ? {} : { body: bodyText }) });
}
function provider(): ModalHostProvider {
  return {
    findByName: vi.fn(async () => null),
    create: vi.fn(async () => ({ id: "sbx_provider_1", state: "running" as const })),
    inspect: vi.fn(async () => ({ state: "stopped" as const })),
    terminate: vi.fn(async () => undefined),
  };
}

describe("Modal Node host boundary", () => {
  it("rejects altered signed operation identity, method, path, and body before provider effects", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const payload = { scope, spec };
    const signed = request("POST", "/v1/sandboxes", payload);

    const changedBody = new Request(signed.url, { method: signed.method, headers: signed.headers,
      body: JSON.stringify({ scope, spec: { ...spec, cpu: 4 } }) });
    expect((await handler(changedBody)).status).toBe(403);

    const changedOperationHeaders = new Headers(signed.headers);
    changedOperationHeaders.set("x-naelao-operation-id", "modal:operation-2");
    expect((await handler(new Request(signed.url, { method: signed.method, headers: changedOperationHeaders,
      body: JSON.stringify(payload) }))).status).toBe(403);

    expect((await handler(new Request(signed.url, { method: "GET", headers: signed.headers }))).status).toBe(403);
    expect((await handler(new Request("http://modal-host/v1/sandboxes/sbx_provider_1", {
      method: "GET", headers: signed.headers,
    }))).status).toBe(403);
    expect(modal.create).not.toHaveBeenCalled();
    expect(modal.inspect).not.toHaveBeenCalled();
  });

  it("uses a deterministic provider name so retried create requests do not create duplicates", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const payload = { scope, spec };
    const created = await handler(request("POST", "/v1/sandboxes", payload));
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ id: "sbx_provider_1", state: "running" });
    const name = vi.mocked(modal.create).mock.calls[0]![0];
    expect(name).toMatch(/^naelao-[a-f0-9]{48}$/);
    vi.mocked(modal.findByName).mockResolvedValueOnce({ id: "sbx_provider_1", state: "running" });
    const replay = await handler(request("POST", "/v1/sandboxes", payload));
    expect(replay.status).toBe(200);
    expect(modal.create).toHaveBeenCalledOnce();
  });

  it("rejects forged or stale internal identity and cross-tenant payload scope", async () => {
    const handler = createModalHostHandler(config, provider(), () => now);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec }, headers({ "x-naelao-internal-token": "bad" })))).status).toBe(403);
    const otherScope = { ...scope, tenantId: "tenant-b" };
    expect((await handler(request("POST", "/v1/sandboxes", { scope: otherScope, spec }))).status).toBe(400);
    const stale = headers();
    stale.set("x-naelao-internal-token", `t=${now - 60_001},v1=${createHmac("sha256", secret).update(`internal:${scope.tenantId}:${now - 60_001}`).digest("hex")}`);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec }, stale))).status).toBe(403);
  });

  it("enforces host-pinned image, region, resource bounds and network policy by omission", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, image: "alpine:latest" } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, region: "eu-west-1" } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, gpu: "H100" } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, image: `registry.example/sandbox:latest@sha256:${"a".repeat(64)}` } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, cpu: 64 } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, memoryMb: config.maxMemoryMb + 1 } }))).status).toBe(400);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec: { ...spec, timeoutSeconds: config.maxTimeoutSeconds + 1 } }))).status).toBe(400);
    expect(modal.create).not.toHaveBeenCalled();
  });

  it("rejects request bodies above 16 KiB before provider dispatch", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec, padding: "x".repeat(17 * 1024) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error_code: "request_too_large" });
    expect(modal.create).not.toHaveBeenCalled();
  });

  it("fails closed while any rollout or private SDK contract gate is off", async () => {
    const modal = provider();
    const handler = createModalHostHandler({ ...config, privateGrpcAccepted: false }, modal, () => now);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec }))).status).toBe(503);
    expect(modal.create).not.toHaveBeenCalled();
  });

  it("recovers a lost create response through lookup and exposes only state, not invented cost", async () => {
    const modal = provider();
    vi.mocked(modal.create).mockRejectedValueOnce(new Error("response lost"));
    vi.mocked(modal.findByName).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "sbx_provider_1", state: "running" })
      .mockResolvedValueOnce({ id: "sbx_provider_1", state: "running" });
    const handler = createModalHostHandler(config, modal, () => now);
    expect((await handler(request("POST", "/v1/sandboxes", { scope, spec }))).status).toBe(200);
    expect(modal.create).toHaveBeenCalledOnce();
    const inspected = await handler(request("GET", "/v1/sandboxes/sbx_provider_1", undefined, headers()));
    expect(await inspected.json()).toEqual({ state: "stopped" });
  });

  it("supports safe state lookup and termination with encoded provider IDs", async () => {
    const modal = provider();
    vi.mocked(modal.findByName).mockResolvedValue({ id: "sbx:provider-1", state: "running" });
    const handler = createModalHostHandler(config, modal, () => now);
    const inspected = await handler(request("GET", "/v1/sandboxes/sbx%3Aprovider-1"));
    expect(inspected.status).toBe(200);
    expect(modal.inspect).toHaveBeenCalledWith("sbx:provider-1");
    expect((await handler(request("DELETE", "/v1/sandboxes/sbx%3Aprovider-1"))).status).toBe(204);
    expect(modal.terminate).toHaveBeenCalledWith("sbx:provider-1");
    expect((await handler(request("GET", "/v1/sandboxes/sbx%2Fprovider-1"))).status).toBe(400);
  });

  it("requires a signed exact tenant/Space/Project scope and proves provider-ID ownership before read or terminate", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const signedRead = request("GET", "/v1/sandboxes/sbx_provider_1");
    const forgedSpace = new Headers(signedRead.headers);
    forgedSpace.set("x-naelao-space-id", "space-b");
    expect((await handler(new Request(signedRead.url, { method: signedRead.method, headers: forgedSpace }))).status).toBe(403);

    expect((await handler(request("GET", "/v1/sandboxes/sbx_provider_1"))).status).toBe(404);
    expect((await handler(request("DELETE", "/v1/sandboxes/sbx_provider_1"))).status).toBe(404);
    expect(modal.inspect).not.toHaveBeenCalled();
    expect(modal.terminate).not.toHaveBeenCalled();

    vi.mocked(modal.findByName).mockResolvedValue({ id: "sbx_provider_1", state: "running" });
    expect((await handler(request("GET", "/v1/sandboxes/sbx_provider_1"))).status).toBe(200);
    expect((await handler(request("DELETE", "/v1/sandboxes/sbx_provider_1"))).status).toBe(204);
    expect(modal.inspect).toHaveBeenCalledOnce();
    expect(modal.terminate).toHaveBeenCalledOnce();
  });
});

describe("Modal host spec validation", () => {
  const create = async (body: unknown, options: { config?: Partial<ModalHostConfig>; modal?: ModalHostProvider } = {}) => {
    const modal = options.modal ?? provider();
    const handler = createModalHostHandler({ ...config, ...options.config }, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", body));
    return { response, modal };
  };
  const expectRefused = async (body: unknown, options: { config?: Partial<ModalHostConfig> } = {}) => {
    const { response, modal } = await create(body, options);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error_code: "modal_sandbox_request_invalid" });
    expect(modal.findByName).not.toHaveBeenCalled();
    expect(modal.create).not.toHaveBeenCalled();
  };

  it.each([
    { name: "a tag-only image", image: "registry.example/sandbox:latest" },
    { name: "an image with a short digest", image: `registry.example/sandbox@sha256:${"a".repeat(63)}` },
    { name: "an image with an upper-case digest", image: `registry.example/sandbox@sha256:${"A".repeat(64)}` },
    { name: "an image pinned with another algorithm", image: `registry.example/sandbox@sha512:${"a".repeat(128)}` },
    { name: "an image with an upper-case repository", image: `Registry.example/sandbox@sha256:${"a".repeat(64)}` },
  ])("refuses $name even when the host is configured with that same image", async ({ image }) => {
    // Digest pinning is enforced by the handler, not only by matching the configured image.
    await expectRefused({ scope, spec: { ...spec, image } }, { config: { image } });
  });

  it("refuses a pinned image that differs from the host-pinned image", async () => {
    await expectRefused({ scope, spec: { ...spec, image: `registry.example/sandbox@sha256:${"b".repeat(64)}` } });
  });

  it.each([
    { name: "a region outside the allow-list", patch: { region: "ap-south-1" } },
    { name: "a region in a different case", patch: { region: "US-EAST-1" } },
    { name: "a numeric region", patch: { region: 1 } },
    { name: "a GPU outside the allow-list", patch: { gpu: "A100" } },
    { name: "a GPU in a different case", patch: { gpu: "l4" } },
    { name: "an empty GPU", patch: { gpu: "" } },
    { name: "CPU below the minimum", patch: { cpu: 0.1 } },
    { name: "negative CPU", patch: { cpu: -1 } },
    { name: "CPU as a string", patch: { cpu: "2" } },
    { name: "CPU above the host limit", patch: { cpu: config.maxCpu + 0.5 } },
    { name: "memory below the minimum", patch: { memoryMb: 127 } },
    { name: "fractional memory", patch: { memoryMb: 1024.5 } },
    { name: "a zero timeout", patch: { timeoutSeconds: 0 } },
    { name: "a fractional timeout", patch: { timeoutSeconds: 1.5 } },
    { name: "a timeout above the host limit", patch: { timeoutSeconds: config.maxTimeoutSeconds + 1 } },
  ])("refuses $name", async ({ patch }) => {
    await expectRefused({ scope, spec: { ...spec, ...patch } });
  });

  it.each(["image", "cpu", "memoryMb", "region", "timeoutSeconds", "gpu"] as const)("refuses a spec without %s", async (field) => {
    const { [field]: _omitted, ...partial } = spec;
    await expectRefused({ scope, spec: partial });
  });

  it.each([
    { name: "network access", extra: { network: "open" } },
    { name: "secrets", extra: { secrets: ["modal-token"] } },
    { name: "volumes", extra: { volumes: { "/data": "shared" } } },
    { name: "a command", extra: { command: ["sh", "-c", "id"] } },
  ])("refuses a spec that adds $name", async ({ extra }) => {
    await expectRefused({ scope, spec: { ...spec, ...extra } });
  });

  it.each([
    { name: "a missing spec", body: { scope } },
    { name: "a spec list", body: { scope, spec: [spec] } },
    { name: "a missing scope", body: { spec } },
    { name: "a scope with an extra key", body: { scope: { ...scope, ownerId: "user-a" }, spec } },
    { name: "a scope without its Project", body: { scope: { tenantId: scope.tenantId, spaceId: scope.spaceId }, spec } },
    { name: "a body Space that differs from the signed Space", body: { scope: { ...scope, spaceId: "space-b" }, spec } },
    { name: "a body Project that differs from the signed Project", body: { scope: { ...scope, projectId: "project-b" }, spec } },
    { name: "a JSON array body", body: [{ scope, spec }] },
  ])("refuses $name", async ({ body }) => {
    await expectRefused(body);
  });

  it("refuses non-JSON and non-UTF-8 bodies before provider effects", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const signedText = request("POST", "/v1/sandboxes", "not json");
    // `request` JSON-encodes its body, so sign raw bytes by hand for these two cases.
    const sign = (bytes: Uint8Array<ArrayBuffer>) => {
      const bodyHash = createHash("sha256").update(bytes).digest("hex");
      const payload = JSON.stringify(["modal-request-v1", String(now), "POST", "/v1/sandboxes", scope.tenantId, scope.spaceId, scope.projectId,
        "modal:operation-1", "create-1", bodyHash]);
      const signed = new Headers(headers());
      signed.set("x-naelao-modal-request-signature", `t=${now},v1=${createHmac("sha256", secret).update(payload).digest("hex")}`);
      return new Request("http://modal-host/v1/sandboxes", { method: "POST", headers: signed, body: bytes });
    };
    expect((await handler(signedText)).status).toBe(400);
    expect((await handler(sign(new TextEncoder().encode("{\"scope\":")))).status).toBe(400);
    expect((await handler(sign(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])))).status).toBe(400);
    expect(modal.create).not.toHaveBeenCalled();
  });

  it("requires a JSON content type for create", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }, headers({ "content-type": "text/plain" })));
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error_code: "content_type_invalid" });
    expect(modal.create).not.toHaveBeenCalled();
  });

  it("reads a body of exactly 16 KiB and refuses one byte more before provider effects", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const base = JSON.stringify({ scope, spec, padding: "" });
    const exact = { scope, spec, padding: "x".repeat(16 * 1024 - base.length) };
    expect(JSON.stringify(exact)).toHaveLength(16 * 1024);
    const over = await handler(request("POST", "/v1/sandboxes", { ...exact, padding: `${exact.padding}x` }));
    expect(over.status).toBe(413);
    expect(await over.json()).toEqual({ error_code: "request_too_large" });
    expect(modal.findByName).not.toHaveBeenCalled();
    // At the limit the body is read, verified and accepted (only spec keys are restricted, not top-level keys).
    const atLimit = await handler(request("POST", "/v1/sandboxes", exact));
    expect(atLimit.status).toBe(200);
    expect(modal.create).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "operation id", header: "x-naelao-operation-id", value: "op id with spaces" },
    { name: "idempotency key", header: "idempotency-key", value: "" },
    { name: "over-long idempotency key", header: "idempotency-key", value: `k${"x".repeat(160)}` },
  ])("refuses an invalid $name before reading the body", async ({ header, value }) => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }, headers({ [header]: value })));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error_code: "modal_operation_identity_invalid" });
    expect(modal.findByName).not.toHaveBeenCalled();
  });

  it.each([
    { name: "the host is disabled", patch: { enabled: false } },
    { name: "the beta terms are not accepted", patch: { betaAccepted: false } },
  ])("fails closed when $name but keeps health public", async ({ patch }) => {
    const modal = provider();
    const handler = createModalHostHandler({ ...config, ...patch }, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error_code: "modal_host_rollout_disabled" });
    const health = await handler(new Request("http://modal-host/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ service: "modal-host", enabled: patch.enabled ?? true });
    expect(modal.findByName).not.toHaveBeenCalled();
  });
});

describe("Modal host provider outcome branches", () => {
  it("rejects an invalid provider receipt instead of returning it", async () => {
    const modal = provider();
    vi.mocked(modal.create).mockResolvedValueOnce({ id: "bad id with spaces", state: "running" });
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error_code: "modal_host_receipt_invalid" });
  });

  it("reports an unknown create outcome when both create and recovery lookup fail, without a second create", async () => {
    const modal = provider();
    vi.mocked(modal.create).mockRejectedValueOnce(new Error("response lost"));
    vi.mocked(modal.findByName).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("lookup failed"));
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error_code: "modal_provider_outcome_unknown" });
    expect(modal.create).toHaveBeenCalledOnce();
    expect(modal.findByName).toHaveBeenCalledTimes(2);
  });

  it("reports an unknown create outcome when recovery finds no sandbox", async () => {
    const modal = provider();
    vi.mocked(modal.create).mockRejectedValueOnce(new Error("timeout"));
    const handler = createModalHostHandler(config, modal, () => now);
    const response = await handler(request("POST", "/v1/sandboxes", { scope, spec }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error_code: "modal_provider_outcome_unknown" });
    expect(modal.create).toHaveBeenCalledOnce();
  });

  it("rejects an invalid inspected state and maps inspect and terminate failures", async () => {
    const modal = provider();
    vi.mocked(modal.findByName).mockResolvedValue({ id: "sbx_provider_1", state: "running" });
    vi.mocked(modal.inspect).mockResolvedValueOnce({ state: "exploded" as never }).mockRejectedValueOnce(new Error("down"));
    vi.mocked(modal.terminate).mockRejectedValueOnce(new Error("lost"));
    const handler = createModalHostHandler(config, modal, () => now);
    const invalid = await handler(request("GET", "/v1/sandboxes/sbx_provider_1"));
    expect(invalid.status).toBe(502);
    expect(await invalid.json()).toEqual({ error_code: "modal_host_receipt_invalid" });
    const down = await handler(request("GET", "/v1/sandboxes/sbx_provider_1"));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error_code: "modal_provider_unavailable" });
    const lost = await handler(request("DELETE", "/v1/sandboxes/sbx_provider_1"));
    expect(lost.status).toBe(503);
    expect(await lost.json()).toEqual({ error_code: "modal_provider_outcome_unknown" });
  });

  it("refuses bodies on read and terminate, unknown paths and unsupported methods before provider effects", async () => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    // GET requests cannot carry a body in the Fetch API; DELETE can, and must not.
    const withBody = await handler(request("DELETE", "/v1/sandboxes/sbx_provider_1", { reason: "x" }));
    expect(withBody.status).toBe(400);
    expect(await withBody.json()).toEqual({ error_code: "request_body_not_supported" });
    expect((await handler(request("GET", "/v1/other"))).status).toBe(404);
    expect((await handler(request("GET", "/v1/sandboxes/sbx_provider_1/logs"))).status).toBe(404);
    const put = await handler(request("PUT", "/v1/sandboxes/sbx_provider_1"));
    expect(put.status).toBe(405);
    expect((await handler(request("GET", "/v1/sandboxes/%E0%A4%A"))).status).toBe(400);
    expect(modal.findByName).not.toHaveBeenCalled();
    expect(modal.inspect).not.toHaveBeenCalled();
    expect(modal.terminate).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a signature with an extra part", value: (valid: string) => `${valid},v2=00` },
    { name: "a signature without a timestamp", value: (valid: string) => valid.replace(/^t=\d+,/, "") },
    { name: "a non-hex signature", value: () => `t=${now},v1=${"z".repeat(64)}` },
    { name: "a stale signature", value: (valid: string) => valid.replace(`t=${now}`, `t=${now - 60_001}`) },
  ])("refuses $name before provider effects", async ({ value }) => {
    const modal = provider();
    const handler = createModalHostHandler(config, modal, () => now);
    const signed = request("POST", "/v1/sandboxes", { scope, spec });
    const altered = new Headers(signed.headers);
    altered.set("x-naelao-modal-request-signature", value(signed.headers.get("x-naelao-modal-request-signature")!));
    const response = await handler(new Request(signed.url, { method: "POST", headers: altered, body: JSON.stringify({ scope, spec }) }));
    expect(response.status).toBe(403);
    expect(modal.findByName).not.toHaveBeenCalled();
  });
});
