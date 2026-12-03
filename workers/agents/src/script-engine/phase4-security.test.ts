import { describe, expect, it, vi } from "vitest";
import { privacyBridgeCard, ScriptToolSurface } from "./tool-surface.js";
import { runAfterStep, validateStepPipeline } from "./step-pipeline.js";

const bucket = { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket;

describe("public tool surface", () => {
  it("physically removes private and high privilege operations", () => {
    const tools = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t" }, ["business-email", "code-exec", "web-search"], { roomType: "public_channel" });
    const operations = tools.availableOperations();
    expect(operations).not.toContain("email.send");
    expect(operations).not.toContain("Bash");
    expect(operations).toContain("search");
    expect(privacyBridgeCard("thread 1", "private")).toMatchObject({ type: "fork_scratchpad_card", target_thread_id: "thread 1" });
  });

  it("hides Project write capabilities from reduced-access callers during discovery", async () => {
    const tools = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t", effectiveRole: "viewer" },
      ["business-email", "document-processing", "r2-workspace", "web-search"]);
    const operations = tools.availableOperations();
    expect(operations).toContain("search");
    expect(operations).not.toContain("email.send");
    expect(operations).not.toContain("Write");
    expect(operations).toContain("document.partition");
    expect(operations).not.toContain("document.summarize");
    expect(operations).not.toContain("document.extract");
    expect(operations).not.toContain("document.compress");
    await expect(tools.run("tools.search", { query: "email" })).resolves.toMatchObject({
      ok: true, output: { results: expect.not.arrayContaining([expect.objectContaining({ name: "email.send" })]) },
    });
    await expect(tools.run("tools.describe", { name: "email.send" })).resolves.toMatchObject({
      ok: true, output: { ok: false, error: expect.stringContaining("Unknown operation") },
    });
  });

  it("exposes only add-only Write for the exact shared_files guest capability", async () => {
    const sharedFiles = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t",
      effectiveRole: "viewer", groupWorkspaceId: "g", groupGuestFileAccess: "shared_files_add_only" }, ["r2-workspace"]);
    const readOnly = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t",
      effectiveRole: "viewer", groupWorkspaceId: "g", groupGuestFileAccess: "read_only" }, ["r2-workspace"]);

    expect(sharedFiles.availableOperations()).toContain("Write");
    expect(sharedFiles.availableOperations()).not.toContain("Edit");
    expect(sharedFiles.availableOperations()).not.toContain("write_file");
    expect(sharedFiles.availableOperations()).not.toContain("Bash");
    expect(readOnly.availableOperations()).not.toContain("Write");
    expect(sharedFiles.availableOperationsGrouped().flatMap(group => Object.values(group.paramHints ?? {}))
      .some(hint => hint.includes("expectedHash: null"))).toBe(true);
  });
});

describe("declarative pipelines", () => {
  it("rejects executable source and returns deterministic gate failures", async () => {
    expect(() => validateStepPipeline({ beforeStep: [{ type: "context_query", indexer: "budget", query: {}, javascript: "alert(1)" }] })).toThrow(/executable/);
    expect(() => validateStepPipeline({ afterStep: [{ type: "verification", command: "rm -rf /" }] })).toThrow(/allowlisted/);
    const result = await runAfterStep({ afterStep: [{ type: "verification", command: "pnpm test" }] }, { query: vi.fn(), verify: vi.fn(async () => ({ ok: false, error: "tests failed" })) });
    expect(result).toEqual({ ok: false, failures: [{ command: "pnpm test", error: "tests failed" }] });
  });
});
