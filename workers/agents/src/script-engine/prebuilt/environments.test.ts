import { describe, expect, it, vi } from "vitest";
import { eligibleEnvironments } from "@naelao/agent-sdk";
import { environments } from "./environments.js";
import { ExecutionSessions, type SessionStorage } from "../../tunnels/execution-sessions.js";
import { publishEnvironmentArtifactBytes } from "../environment-artifacts.js";
import { workspacePrefix } from "../types.js";
import type { PrebuiltOpContext } from "./index.js";
function memoryBucket() {
  const objects = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string>; contentType?: string }>();
  let revision = 0;
  const bucket = {
    head: async (key: string) => { const value = objects.get(key); return value ? { size: value.bytes.length, etag: value.etag, customMetadata: value.customMetadata } : null; },
    get: async (key: string) => { const value = objects.get(key); return value ? { size: value.bytes.length, customMetadata: value.customMetadata,
      httpMetadata: value.contentType ? { contentType: value.contentType } : undefined, arrayBuffer: async () => value.bytes.slice().buffer } : null; },
    put: async (key: string, value: Uint8Array, options: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string }; customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }) => {
      const prior = objects.get(key);
      if (options.onlyIf?.etagDoesNotMatch === "*" && prior || options.onlyIf?.etagMatches && prior?.etag !== options.onlyIf.etagMatches) return null;
      const etag = String(++revision); objects.set(key, { bytes: value.slice(), etag, customMetadata: options.customMetadata ?? {}, contentType: options.httpMetadata?.contentType });
      return { etag };
    },
  } as unknown as R2Bucket;
  return { bucket, objects };
}
function fixture() {
  const data = new Map<string, unknown>();
  let queue = Promise.resolve();
  const storage = { transaction: (fn: (tx: unknown) => Promise<unknown>) => {
    const operation = queue.then(() => fn({ get: async (key: string) => structuredClone(data.get(key)), put: async (key: string, value: unknown) => { data.set(key, structuredClone(value)); }, delete: async (key: string) => { data.delete(key); } }));
    queue = operation.then(() => undefined, () => undefined); return operation;
  } } as SessionStorage;
  const machine = { machineId: "gpu", updatedAt: Date.now(), hardware: { capabilities: ["cuda", "bash"], apps: [{ id: "blender" }] }, grants: [{ actorId: "owner", projectId: "project" as string | undefined, expiresAt: Date.now() + 60000, commands: ["python train.py"], shellAccess: undefined as "sandboxed" | undefined, externalUse: ["capability"] }] };
  const ctx = { env: { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", runId: "run", humanInvokerId: "owner", nativeExecutionAllowed: true, maxTier: 6,
    executionSessions: new ExecutionSessions(storage), scriptsBucket: {}, reserveExternalEnvironment: vi.fn(async () => undefined), finalizeExternalEnvironment: vi.fn(async () => undefined),
    containerRuntimeInventory: vi.fn(async () => ({ installed: [{ installationId: "runtime", projectId: "project", scope: "PROJECT_SHARED", contract: { image: "image", exportedBinaries: ["node"] } }],
      catalogue: [{ id: "runtime-image", available: true, image: "image" }], projectRuntimeImages: [{ image: "image", capabilities: ["extension.native_execute"] as const }] })),
    codeRunner: { run: vi.fn(async () => ({ ok: true, output: { stdout: "built" }, tier: 6, actual_tier: 6, engine: "container" })) },
    localTunnel: { list: vi.fn(async () => [machine]), status: vi.fn(async () => ({ connected: true })), exec: vi.fn(async () => ({ ok: true, status: "sent", request_id: "request" })), requestStatus: vi.fn(async () => ({ ok: true, result: { status: "succeeded", stdout: "trained" } })) },
  }, authorizeShell: vi.fn(async () => true) } as unknown as PrebuiltOpContext;
  return { ctx, machine };
}
const execute = environments.operations["environment.execute"]!;
describe("environment tool host integration", () => {
  it("isolates space-extension environment cards from the assistant workspace", async () => {
    const extension = fixture(), assistant = fixture();
    for (const item of [extension, assistant]) {
      item.ctx.env.projectId = undefined;
      item.machine.grants[0]!.projectId = undefined;
    }
    extension.ctx.env.spaceWorkspaceExtensionId = "extension_123";
    const extensionCards = (await environments.operations["environment.list"]!({}, extension.ctx) as { environments: Array<{ id: string; scope: "SPACE_SHARED" | "ASSISTANT_PRIVATE"; workspaceId?: string }> }).environments;
    const assistantCards = (await environments.operations["environment.list"]!({}, assistant.ctx) as { environments: Array<{ id: string; scope: "SPACE_SHARED" | "ASSISTANT_PRIVATE"; workspaceId?: string }> }).environments;
    expect(extensionCards[0]).toMatchObject({ scope: "SPACE_SHARED", workspaceId: "extension_123" });
    expect(assistantCards[0]).toMatchObject({ scope: "ASSISTANT_PRIVATE" });
    expect(eligibleEnvironments(extensionCards as never, { tenantId: "tenant", spaceId: "space", scope: "ASSISTANT_PRIVATE" }, { capabilities: ["cuda"], mode: "capability" })).toHaveLength(0);
  });
  it("does not expose private project or machine environments to a guest group workspace", async () => {
    const { ctx } = fixture();
    ctx.env.groupWorkspaceId = "group-a";
    await expect(environments.operations["environment.list"]!({}, ctx)).rejects.toThrow("environment_scoped_native_authority_required");
    expect(ctx.env.containerRuntimeInventory).not.toHaveBeenCalled();
    expect(ctx.env.localTunnel?.list).not.toHaveBeenCalled();
  });
  it("imports a small binary from the explicitly selected machine into scoped immutable storage", async () => {
    const { ctx } = fixture();
    const bytes = new Uint8Array([0, 255, 8, 13]);
    const objects = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string> }>();
    ctx.env.scriptsBucket = {
      head: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length } : null; },
      get: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length, arrayBuffer: async () => value.bytes.slice().buffer } : null; },
      put: async (key: string, value: Uint8Array, options: { onlyIf?: { etagDoesNotMatch?: string }; customMetadata?: Record<string, string> }) => {
        if (options.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
        objects.set(key, { bytes: value, etag: "etag", customMetadata: options.customMetadata ?? {} }); return { etag: "etag" };
      },
    } as unknown as R2Bucket;
    ctx.env.localTunnel!.exec = vi.fn(async input => input.params.length === 0
      ? ({ ok: true, status: "succeeded", request_id: "read-meta", result: { encoding: "base64", content: "", bytes: 0, offset: 0, total_bytes: bytes.length, fingerprint: "1:2:4:3:4" } })
      : ({ ok: true, status: "succeeded", request_id: "read-1", result: { encoding: "base64", content: btoa("\0\u00ff\b\r"), bytes: bytes.length, offset: 0, total_bytes: bytes.length, fingerprint: "1:2:4:3:4" } }));
    const result = await environments.operations["environment.artifact_import"]!({ machine_id: "gpu", path: "/home/owner/data.bin" }, ctx);
    expect(result).toMatchObject({ bytes: bytes.length, immutable: true, machine_id: "gpu" });
    expect(ctx.env.localTunnel.exec).toHaveBeenCalledWith(expect.objectContaining({ machine: "gpu", op: "read_file", params: { path: "/home/owner/data.bin", encoding: "base64", offset: 0, length: 0 } }));
    expect(objects.has(`workspace-artifacts/${ctx.env.tenantId}/${ctx.env.spaceId}/${ctx.env.projectId}/environment/${(result as { digest: string }).digest}`)).toBe(true);
  });
  it("exports only a verified bounded artifact and asks the bridge to create a new local file", async () => {
    const { ctx } = fixture(), bytes = new Uint8Array([0, 255, 8, 13]);
    const objects = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string> }>();
    ctx.env.scriptsBucket = {
      head: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length } : null; },
      get: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length, arrayBuffer: async () => value.bytes.slice().buffer } : null; },
      put: async (key: string, value: Uint8Array, options: { onlyIf?: { etagDoesNotMatch?: string }; customMetadata?: Record<string, string> }) => {
        if (options.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
        objects.set(key, { bytes: value, etag: "etag", customMetadata: options.customMetadata ?? {} }); return { etag: "etag" };
      },
    } as unknown as R2Bucket;
    const artifact = await publishEnvironmentArtifactBytes(ctx.env, bytes, "test");
    ctx.env.localTunnel!.exec = vi.fn(async () => ({ ok: true, status: "succeeded", request_id: "write-1", result: { written: true, bytes: bytes.length } }));
    expect(await environments.operations["environment.artifact_export"]!({ machine_id: "gpu", digest: artifact.digest, path: "/home/owner/new.bin" }, ctx)).toMatchObject({ exported: true, bytes: bytes.length });
    expect(ctx.env.localTunnel.exec).toHaveBeenCalledWith(expect.objectContaining({ machine: "gpu", op: "write_file", params: expect.objectContaining({ path: "/home/owner/new.bin", encoding: "base64", create_only: true }) }));
  });
  it("imports and exports selected Cloudflare sidecar artifacts through scoped calls", async () => {
    const { ctx } = fixture(), storage = memoryBucket();
    ctx.env.projectId = undefined;
    ctx.env.scriptsBucket = storage.bucket;
    ctx.env.withProjectWorkspaceMutation = async operation => operation();
    const sourcePath = workspacePrefix(ctx.env) + "src/input.txt";
    await storage.bucket.put(sourcePath, new TextEncoder().encode("project input"), { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: {} });
    ctx.env.transferContainerArtifact = vi.fn(async input => ({ request_id: input.requestId, direction: input.direction, path: input.path,
      digest: input.digest ?? "b".repeat(64), bytes: 13, status: "complete" as const }));

    const imported = await environments.operations["environment.sidecar_artifact_import"]!({ installation_id: "runtime", source_path: "src/input.txt",
      destination_path: "inputs/input.txt", expected_hash: null, request_id: "sidecar-import" }, ctx);
    expect(imported).toMatchObject({ request_id: "sidecar-import", direction: "import", path: "inputs/input.txt" });
    expect(ctx.env.transferContainerArtifact).toHaveBeenCalledWith(expect.objectContaining({ installationId: "runtime", direction: "import", expectedHash: null }));

    const output = await publishEnvironmentArtifactBytes(ctx.env, new TextEncoder().encode("sidecar output"), "sidecar:runtime:output.txt");
    ctx.env.transferContainerArtifact = vi.fn(async input => ({ request_id: input.requestId, direction: input.direction, path: input.path,
      digest: output.digest, bytes: output.bytes, status: "complete" as const }));
    const exported = await environments.operations["environment.sidecar_artifact_export"]!({ installation_id: "runtime", source_path: "out/result.txt",
      destination_path: "out/result.txt", expected_hash: null, request_id: "sidecar-export" }, ctx);
    expect(exported).toMatchObject({ restored: true, digest: output.digest, path: "out/result.txt", request_id: "sidecar-export" });
    expect(storage.objects.has(sourcePath)).toBe(true);
    expect(storage.objects.get(workspacePrefix(ctx.env) + "out/result.txt")?.bytes).toEqual(new TextEncoder().encode("sidecar output"));
  });
  it("copies Project extension inputs and outputs in the checked Project workspace without a sidecar call", async () => {
    const { ctx } = fixture(), storage = memoryBucket();
    ctx.env.scriptsBucket = storage.bucket;
    ctx.env.workspaceBucket = storage.bucket;
    ctx.env.immutableArtifactBucket = storage.bucket;
    ctx.env.withProjectWorkspaceMutation = async operation => operation();
    const sourceKey = workspacePrefix(ctx.env) + "src/input.txt";
    await storage.bucket.put(sourceKey, new TextEncoder().encode("project input"), { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: {} });
    ctx.env.transferContainerArtifact = vi.fn();

    const imported = await environments.operations["environment.sidecar_artifact_import"]!({ installation_id: "runtime", source_path: "src/input.txt",
      destination_path: "inputs/input.txt", expected_hash: null, request_id: "project-import" }, ctx);
    expect(imported).toMatchObject({ runtime: "project-main", source_path: "src/input.txt", path: "inputs/input.txt", request_id: "project-import" });
    expect(storage.objects.get(workspacePrefix(ctx.env) + "inputs/input.txt")?.bytes).toEqual(new TextEncoder().encode("project input"));
    await expect(environments.operations["environment.sidecar_artifact_import"]!({ installation_id: "runtime", source_path: "src/input.txt",
      destination_path: "inputs/input.txt", expected_hash: null, request_id: "project-import" }, ctx)).resolves.toMatchObject({ already_present: true });

    const exported = await environments.operations["environment.sidecar_artifact_export"]!({ installation_id: "runtime", source_path: "inputs/input.txt",
      destination_path: "out/result.txt", expected_hash: null, request_id: "project-export" }, ctx);
    expect(exported).toMatchObject({ runtime: "project-main", source_path: "inputs/input.txt", path: "out/result.txt", request_id: "project-export" });
    expect(storage.objects.get(workspacePrefix(ctx.env) + "out/result.txt")?.bytes).toEqual(new TextEncoder().encode("project input"));
    expect(ctx.env.transferContainerArtifact).not.toHaveBeenCalled();
  });
  it("preserves a concurrent Project workspace change during extension artifact publication", async () => {
    const { ctx } = fixture(), storage = memoryBucket();
    ctx.env.scriptsBucket = storage.bucket;
    ctx.env.workspaceBucket = storage.bucket;
    ctx.env.immutableArtifactBucket = storage.bucket;
    ctx.env.withProjectWorkspaceMutation = async operation => operation();
    await storage.bucket.put(workspacePrefix(ctx.env) + "src/input.txt", new TextEncoder().encode("project input"), { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: {} });
    await storage.bucket.put(workspacePrefix(ctx.env) + "out/result.txt", new TextEncoder().encode("newer workspace content"), { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: {} });

    await expect(environments.operations["environment.sidecar_artifact_export"]!({ installation_id: "runtime", source_path: "src/input.txt",
      destination_path: "out/result.txt", expected_hash: null, request_id: "project-conflict" }, ctx)).rejects.toThrow("changed concurrently");
    expect(new TextDecoder().decode(storage.objects.get(workspacePrefix(ctx.env) + "out/result.txt")?.bytes)).toBe("newer workspace content");
  });
  it("records an export publication conflict while preserving the immutable artifact", async () => {
    const { ctx } = fixture(), storage = memoryBucket();
    ctx.env.projectId = undefined;
    ctx.env.scriptsBucket = storage.bucket;
    ctx.env.withProjectWorkspaceMutation = async operation => operation();
    const bytes = new TextEncoder().encode("sidecar output");
    const artifact = await publishEnvironmentArtifactBytes(ctx.env, bytes, "sidecar:runtime:out/result.txt");
    await storage.bucket.put(workspacePrefix(ctx.env) + "out/result.txt", new TextEncoder().encode("newer workspace content"), { customMetadata: {} });
    ctx.env.transferContainerArtifact = vi.fn(async input => ({ request_id: input.requestId, direction: input.direction, path: input.path,
      digest: artifact.digest, bytes: artifact.bytes, status: "complete" as const }));
    ctx.env.reportContainerArtifactTransferOutcome = vi.fn(async () => undefined);

    await expect(environments.operations["environment.sidecar_artifact_export"]!({ installation_id: "runtime", source_path: "out/result.txt",
      destination_path: "out/result.txt", expected_hash: null, request_id: "conflicted-sidecar-export" }, ctx)).rejects.toThrow("changed concurrently");
    expect(ctx.env.transferContainerArtifact).toHaveBeenCalledWith(expect.objectContaining({ workspacePath: "out/result.txt", expectedHash: null }));
    expect(ctx.env.reportContainerArtifactTransferOutcome).toHaveBeenCalledWith(expect.objectContaining({ requestId: "conflicted-sidecar-export",
      outcome: "workspace_publication_conflict", workspacePath: "out/result.txt", expectedHash: null }));
    expect(new TextDecoder().decode(storage.objects.get(workspacePrefix(ctx.env) + "out/result.txt")?.bytes)).toBe("newer workspace content");
    expect(storage.objects.has(`workspace-artifacts/${ctx.env.tenantId}/${ctx.env.spaceId}/space/environment/${artifact.digest}`)).toBe(true);
  });
  it("records conflicts reported by the checked coordinator publisher", async () => {
    const { ctx } = fixture(), storage = memoryBucket();
    ctx.env.projectId = undefined;
    ctx.env.scriptsBucket = storage.bucket;
    const artifact = await publishEnvironmentArtifactBytes(ctx.env, new TextEncoder().encode("checked sidecar output"), "sidecar:runtime:out/result.txt");
    ctx.env.publishWorkspaceChecked = async () => { throw new Error("workspace_checked_publication_failed:409"); };
    ctx.env.transferContainerArtifact = vi.fn(async input => ({ request_id: input.requestId, direction: input.direction, path: input.path,
      digest: artifact.digest, bytes: artifact.bytes, status: "complete" as const }));
    ctx.env.reportContainerArtifactTransferOutcome = vi.fn(async () => undefined);

    await expect(environments.operations["environment.sidecar_artifact_export"]!({ installation_id: "runtime", source_path: "out/result.txt",
      destination_path: "out/result.txt", expected_hash: null, request_id: "checked-conflict-export" }, ctx)).rejects.toThrow("workspace_checked_publication_failed:409");
    expect(ctx.env.reportContainerArtifactTransferOutcome).toHaveBeenCalledWith(expect.objectContaining({ outcome: "workspace_publication_conflict",
      requestId: "checked-conflict-export" }));
  });
  it("exports larger artifacts as bounded chunks and finalizes only the last chunk", async () => {
    const { ctx } = fixture(), bytes = new Uint8Array(Array.from({ length: 20_000 }, (_, index) => index % 251));
    const objects = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string> }>();
    ctx.env.scriptsBucket = {
      head: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length } : null; },
      get: async (key: string) => { const value = objects.get(key); return value ? { ...value, size: value.bytes.length, arrayBuffer: async () => value.bytes.slice().buffer } : null; },
      put: async (key: string, value: Uint8Array, options: { onlyIf?: { etagDoesNotMatch?: string }; customMetadata?: Record<string, string> }) => {
        if (options.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
        objects.set(key, { bytes: value, etag: "etag", customMetadata: options.customMetadata ?? {} }); return { etag: "etag" };
      },
    } as unknown as R2Bucket;
    const artifact = await publishEnvironmentArtifactBytes(ctx.env, bytes, "large-test");
    ctx.env.localTunnel!.exec = vi.fn(async input => ({ ok: true, status: "succeeded", request_id: input.requestId, result: { written: true } }));
    expect(await environments.operations["environment.artifact_export"]!({ machine_id: "gpu", digest: artifact.digest, path: "/home/owner/large.bin" }, ctx))
      .toMatchObject({ exported: true, bytes: bytes.length, chunks: 3 });
    const calls = vi.mocked(ctx.env.localTunnel.exec).mock.calls.map(call => call[0]);
    expect(calls).toHaveLength(3);
    expect(calls.map(call => call.params.content.length)).toEqual([10924, 10924, 4824]);
    expect(calls.slice(0, 2).every(call => call.params.finalize === false)).toBe(true);
    expect(calls[2]!.params.finalize).toBe(true);
  });
  it("enforces the caller's read/write file role before machine transfers", async () => {
    const { ctx } = fixture();
    ctx.authorizeShell = vi.fn(async () => false);
    await expect(environments.operations["environment.artifact_import"]!({ machine_id: "gpu", path: "/home/owner/private.bin" }, ctx)).rejects.toThrow("environment_artifact_read_denied");
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
    await expect(environments.operations["environment.artifact_export"]!({ machine_id: "gpu", digest: "a".repeat(64), path: "/home/owner/new.bin" }, ctx)).rejects.toThrow("environment_artifact_write_denied");
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
  });
  it("pins an installation and returns confirmed results without re-executing", async () => {
    const { ctx } = fixture(), args = { session_id: "build", action_id: "compile", command: "npm run build" };
    await execute(args, ctx); await execute(args, ctx);
    expect(ctx.env.codeRunner!.run).toHaveBeenCalledTimes(1);
    expect(ctx.env.reserveExternalEnvironment).not.toHaveBeenCalled();
    expect(ctx.env.codeRunner!.run).toHaveBeenCalledWith(expect.objectContaining({ projectRuntimeInstallationId: "runtime", runId: "run", projectId: "project" }));
  });
  it("says on a computer's card that its screen may be used, only when a grant allows it", async () => {
    const { ctx, machine } = fixture();
    const listed = async () => (await environments.operations["environment.list"]!({}, ctx) as { environments: Array<{ id: string; capabilities: string[] }> }).environments
      .find(card => card.id === "gpu")!.capabilities;
    expect(await listed()).toEqual(["cuda", "bash"]);
    Object.assign(machine.grants[0]!, { screen: "view" });
    expect(await listed()).toEqual(["cuda", "bash", "screen:view"]);
    Object.assign(machine.grants[0]!, { screen: "control" });
    expect(await listed()).toEqual(["cuda", "bash", "screen:view", "screen:control"]);
  });
  it("hides direct specialist installations from Project environment selection", async () => {
    const { ctx } = fixture();
    ctx.env.containerRuntimeInventory = vi.fn(async () => ({
      installed: [{ installationId: "legacy-media", projectId: "project", scope: "PROJECT_SHARED", contract: { image: "media-image", exportedBinaries: ["ffmpeg"] } }],
      catalogue: [{ id: "ffmpeg", available: true, image: "media-image" }], projectRuntimeImages: [],
    }));
    const cards = (await environments.operations["environment.list"]!({}, ctx) as { environments: Array<{ id: string; available: boolean }> }).environments;
    expect(cards.find(card => card.id === "legacy-media")).toMatchObject({ available: false });
    await expect(execute({ session_id: "legacy-media", action_id: "run", command: "ffmpeg -version", capabilities: ["ffmpeg"], mode: "managed" }, ctx)).rejects.toThrow();
    expect(ctx.env.codeRunner!.run).not.toHaveBeenCalled();
  });
  it("applies the signed worker runtime recommendation to managed target selection", async () => {
    const { ctx } = fixture();
    ctx.env.preferredRuntimeCapability = "ffmpeg";
    ctx.env.containerRuntimeInventory = vi.fn(async () => ({
      installed: [
        { installationId: "runtime", projectId: "project", contract: { image: "image", exportedBinaries: ["node"] } },
        { installationId: "media-runtime", projectId: "project", contract: { image: "media-image", exportedBinaries: ["ffmpeg"] } },
      ],
      catalogue: [{ id: "runtime-image", available: true, image: "image" }, { id: "media-image", available: true, image: "media-image" }],
      projectRuntimeImages: [{ image: "image", capabilities: ["extension.native_execute"] }, { image: "media-image", capabilities: ["extension.native_execute"] }],
    }));
    await execute({ session_id: "media-task", action_id: "convert", command: "ffmpeg -i input.mp4 output.mp4" }, ctx);
    expect(ctx.env.codeRunner!.run).toHaveBeenCalledWith(expect.objectContaining({ projectRuntimeInstallationId: "media-runtime", projectId: "project" }));
  });
  it("fails closed when the preferred runtime capability is no longer installed", async () => {
    const { ctx } = fixture();
    ctx.env.preferredRuntimeCapability = "ffmpeg";
    ctx.env.containerRuntimeInventory = vi.fn(async () => ({
      installed: [{ installationId: "runtime", projectId: "project", scope: "PROJECT_SHARED",
        contract: { image: "image", exportedBinaries: ["node"] } }],
      catalogue: [{ id: "runtime-image", available: true, image: "image" }],
      projectRuntimeImages: [{ image: "image", capabilities: ["extension.native_execute"] as const }],
    }));

    await expect(execute({ session_id: "resumed-media-task", action_id: "convert",
      command: "ffmpeg -i input.mp4 output.mp4", capabilities: ["ffmpeg"], mode: "managed" }, ctx)).rejects.toThrow();
    expect(ctx.env.codeRunner!.run).not.toHaveBeenCalled();
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
  });
  it("routes a consented exact command to a GPU and reconciles its receipt", async () => {
    const { ctx } = fixture(), args = { session_id: "gpujob", action_id: "train", command: "python train.py", capabilities: ["cuda"], mode: "capability" };
    expect(await execute(args, ctx)).toMatchObject({ status: "sent", environment_id: "gpu" });
    await expect(execute({ ...args, command: "python steal.py", action_id: "other" }, ctx)).rejects.toThrow();
    ctx.env.localTunnel!.status = vi.fn(async () => ({ connected: false }));
    ctx.env.runId = "next-run";
    await environments.operations["environment.status"]!({ session_id: "gpujob", action_id: "train" }, ctx);
    expect(ctx.env.localTunnel!.requestStatus).toHaveBeenCalledWith("gpu", "request", "run");
    expect(ctx.env.reserveExternalEnvironment).toHaveBeenCalledTimes(1);
    expect(ctx.env.finalizeExternalEnvironment).toHaveBeenCalledWith(expect.any(String), "settle", 1);
    expect(await execute(args, ctx)).toMatchObject({ status: "succeeded", stdout: "trained" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("names the session and action itself when a model leaves them out, without running a repeat twice", async () => {
    const { ctx } = fixture();
    const args = { command: "python train.py", capabilities: ["cuda"], mode: "capability", job: true };
    const first = await execute(args, ctx) as { session_id: string; action_id: string };
    expect(first).toMatchObject({ status: "sent", session_id: expect.stringMatching(/^run-/), action_id: expect.stringMatching(/^act-/) });
    // The repeat gets the same names, so it is refused as already sent instead of starting a second job.
    await expect(execute(args, ctx)).rejects.toThrow("environment_action_reconciliation_required");
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
    expect(await environments.operations["environment.status"]!({ session_id: null }, ctx)).toMatchObject({ error: "environment_action_not_found" });
  });

  it("starts a long job on a connected computer and reads its output later (D16.M4.2)", async () => {
    const { ctx } = fixture();
    const args = { session_id: "build-1", action_id: "a1", command: "python train.py", capabilities: ["cuda"], mode: "capability", job: true };
    await environments.operations["environment.execute"]!(args, ctx);
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledWith(expect.objectContaining({ jobMinutes: 10 }));
    ctx.env.localTunnel!.requestStatus = vi.fn(async (_m: string, _r: string, _run?: string, page?: number) =>
      ({ ok: true, result: { status: "succeeded" }, output: { page: page ?? 0, pages: 2, stdout: page ? "tail" : "head", stderr: "" } }));
    const status = environments.operations["environment.status"]!;
    expect(await status({ session_id: "build-1", action_id: "a1" }, ctx)).toMatchObject({ status: "succeeded", output: { stdout: "head", pages: 2 } });
    expect(await status({ session_id: "build-1", action_id: "a1", page: 1 }, ctx)).toMatchObject({ output: { stdout: "tail" } });
  });

  it("lets a later run, with its own storage, list and read a job another run started", async () => {
    const saved: Array<Record<string, string>> = [];
    const shared = { record: async (job: never) => { saved.unshift(job); }, list: async () => saved as never };
    const first = fixture(), later = fixture();
    first.ctx.env.environmentJobs = shared; later.ctx.env.environmentJobs = shared;
    await execute({ session_id: "build-9", action_id: "a1", command: "python train.py", capabilities: ["cuda"], mode: "capability", job: true }, first.ctx);
    const status = environments.operations["environment.status"]!;
    expect(await status({ session_id: "nope", action_id: "a1" }, later.ctx)).toMatchObject({ error: "environment_action_not_found", recent_jobs: [{ session_id: "build-9", action_id: "a1", command: "python train.py" }] });
    expect(await status({}, later.ctx)).toMatchObject({ status: "succeeded", session_id: "build-9", action_id: "a1" });
    expect(await status({ session_id: "build-9", action_id: "a1" }, later.ctx)).toMatchObject({ status: "succeeded", request_id: "request" });
    expect(later.ctx.env.localTunnel!.requestStatus).toHaveBeenCalledWith("gpu", "request", "run", undefined);
    expect(later.ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
  });
  it("runs on a named connected computer even when the model also says managed", async () => {
    const { ctx } = fixture();
    expect(await execute({ session_id: "named", action_id: "a", command: "python train.py", capabilities: ["cuda"], mode: "managed", target_id: "gpu" }, ctx))
      .toMatchObject({ environment_id: "gpu" });
  });

  it("keeps a connected computer's filesystem local and binds cwd into the action identity", async () => {
    const { ctx } = fixture(), args = { session_id: "local", action_id: "edit", command: "python train.py", cwd: "/home/owner/project", capabilities: ["cuda"], mode: "capability" };
    await execute(args, ctx);
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledWith(expect.objectContaining({ params: { command: args.command, cwd: args.cwd } }));
    await expect(execute({ ...args, cwd: "/home/owner/other" }, ctx)).rejects.toThrow("environment_action_conflict");
    expect(ctx.env.containerRuntimeInventory).toHaveBeenCalled();
  });
  it("uses a computer named by target_id without the model also choosing a mode", async () => {
    const { ctx, machine } = fixture();
    machine.grants[0]!.commands = [];
    machine.grants[0]!.shellAccess = "sandboxed";
    machine.grants[0]!.projectId = undefined;
    const result = await execute({ session_id: "local-shell", action_id: "list", command: "find . -maxdepth 1", capabilities: ["bash"], target_id: "gpu" }, ctx);
    expect(result).toMatchObject({ status: "sent", environment_id: "gpu" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("selects a machine with a dual-approved sandboxed-shell grant", async () => {
    const { ctx, machine } = fixture();
    machine.grants[0]!.commands = [];
    machine.grants[0]!.shellAccess = "sandboxed";
    machine.grants[0]!.projectId = undefined;
    const result = await execute({ session_id: "local-shell", action_id: "list", command: "find . -maxdepth 1", capabilities: ["bash"], mode: "capability", target_id: "gpu" }, ctx);
    expect(result).toMatchObject({ status: "sent", environment_id: "gpu" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("routes only to a connected machine with the requested fresh app profile", async () => {
    const { ctx, machine } = fixture();
    machine.hardware.apps = [{ id: "browser", connectionId: "profile-a", authenticatedAt: Date.now() }];
    const args = { session_id: "browser-session", action_id: "open", command: "python train.py", capabilities: ["cuda"], mode: "capability", target_id: "gpu", app_id: "browser", connection_id: "profile-a" };
    expect(await execute(args, ctx)).toMatchObject({ environment_id: "gpu" });
    await expect(execute({ ...args, action_id: "wrong-app", app_id: "office" }, ctx)).rejects.toThrow("environment_session_target_unavailable");
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("allows host-verified last-resort fallback only when no managed runtime fits", async () => {
    const { ctx, machine } = fixture();
    machine.grants[0]!.externalUse = ["fallback"];
    const fallback = { session_id: "fallback-cuda", action_id: "train", command: "python train.py", capabilities: ["cuda"], mode: "fallback", target_id: "gpu" };
    expect(await execute(fallback, ctx)).toMatchObject({ environment_id: "gpu" });
    const managedFits = { ...fallback, session_id: "fallback-bash", action_id: "list", capabilities: ["bash"], target_id: undefined };
    expect(await execute(managedFits, ctx)).toMatchObject({ stdout: "built" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("uses last-resort fallback when the host reports managed providers unavailable", async () => {
    const { ctx, machine } = fixture();
    machine.grants[0]!.externalUse = ["fallback"];
    ctx.env.managedEnvironmentsUnavailable = true;
    const args = { session_id: "provider-down", action_id: "step", command: "python train.py", capabilities: ["bash"], mode: "fallback", target_id: "gpu" };
    expect(await execute(args, ctx)).toMatchObject({ environment_id: "gpu" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("reserves plan quota before dispatch and lets a quota-denied action retry safely", async () => {
    const { ctx } = fixture(), args = { session_id: "quota-gpu", action_id: "train", command: "python train.py", capabilities: ["cuda"], mode: "capability", target_id: "gpu" };
    vi.mocked(ctx.env.reserveExternalEnvironment!).mockRejectedValueOnce(new Error("quota exceeded"));
    await expect(execute(args, ctx)).rejects.toThrow("external_environment_admission_denied");
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
    expect(await execute(args, ctx)).toMatchObject({ status: "sent", environment_id: "gpu" });
    expect(ctx.env.reserveExternalEnvironment).toHaveBeenCalledTimes(2);
    expect(ctx.env.localTunnel!.exec).toHaveBeenCalledTimes(1);
  });
  it("does not accept caller-supplied fallback evidence and enforces execution ceilings", async () => {
    const { ctx } = fixture(), args = { session_id: "session", action_id: "step", command: "python train.py", mode: "fallback", managedUnavailable: true };
    expect(await execute(args, ctx)).toMatchObject({ stdout: "built" });
    ctx.env.maxTier = 2;
    await expect(execute({ ...args, session_id: "low-tier", mode: "capability" }, ctx)).rejects.toThrow("native_execution_denied");
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
  });
  it("checks shell authorization even for a granted tunnel command", async () => {
    const { ctx } = fixture(); ctx.authorizeShell = async () => false;
    await expect(execute({ session_id: "session", action_id: "step", command: "python train.py", capabilities: ["cuda"], mode: "capability" }, ctx)).rejects.toThrow("shell_permission_denied");
    expect(ctx.env.localTunnel!.exec).not.toHaveBeenCalled();
  });

  it("looks at a connected computer's screen and sends one input to it (D16.M12)", async () => {
    const { ctx } = fixture();
    ctx.env.localTunnel!.exec = vi.fn(async (input: { op: string }) => input.op === "screen_capture"
      ? { ok: true, status: "succeeded", request_id: "r", result: { image: "AAAA", mime: "image/jpeg", width: 2560, height: 1440 } }
      : { ok: true, status: "succeeded", request_id: "r2", result: { done: "click" } }) as never;
    await expect(environments.operations["environment.screen"]!({ machine_id: "gpu" }, ctx))
      .resolves.toMatchObject({ ok: true, image_base64: "AAAA", screen_width: 2560, picture_scale: 2 });
    await expect(environments.operations["environment.screen_input"]!({ machine_id: "gpu", type: "click", x: "5", y: 6, extra: "x" }, ctx)).resolves.toEqual({ ok: true, done: "click" });
    expect(ctx.env.localTunnel!.exec).toHaveBeenLastCalledWith({ machine: "gpu", op: "screen_input", params: { type: "click", x: 5, y: 6 } });
    await expect(environments.operations["environment.screen"]!({ machine_id: "other" }, ctx)).rejects.toThrow("environment_machine_unavailable");
  });
});

describe("the cloud desktop as a computer a bot can look at", () => {
  const list = async (ctx: PrebuiltOpContext) => ((await environments.operations!["environment.list"]!({}, ctx)) as { environments: Array<{ id: string; capabilities: string[] }> }).environments;
  it("is offered only to a bot allowed a computer of its own, as a screen and nothing else", async () => {
    const { ctx } = fixture();
    ctx.env.cloudDesktop = vi.fn(async () => ({ ok: true, result: { data: "aGk=", width: 1280, height: 800 } }));
    expect((await list(ctx)).find(card => card.id === "cloud-desktop")?.capabilities).toEqual(["screen:view", "screen:control"]);
    ctx.env.maxTier = 5 as never;
    expect((await list(ctx)).some(card => card.id === "cloud-desktop")).toBe(false);
    await expect(environments.operations!["environment.screen"]!({ machine_id: "cloud-desktop" }, ctx)).rejects.toThrow("environment_machine_unavailable");
    expect(ctx.env.cloudDesktop).not.toHaveBeenCalled();
  });
  it("looks and clicks on this run's own desktop, whatever else the call names", async () => {
    const { ctx } = fixture();
    const desktop = vi.fn(async (_input?: Record<string, unknown>) => ({ ok: true, result: { data: "aGk=", width: 1280, height: 800 } }));
    ctx.env.cloudDesktop = desktop;
    expect(await environments.operations!["environment.screen"]!({ machine_id: "cloud-desktop", project_id: "other" }, ctx)).toMatchObject({ ok: true, image_base64: "aGk=" });
    await environments.operations!["environment.screen_input"]!({ machine_id: "cloud-desktop", type: "click", x: "3", y: "4", projectId: "other" }, ctx);
    expect(desktop.mock.calls).toEqual([[undefined], [{ type: "click", x: 3, y: 4 }]]);
  });
});
