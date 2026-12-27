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

  it("gives a shared Project grant the member read set plus only its own file writes", () => {
    const of = (access?: "shared_files_add_only" | "full") => new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t",
      effectiveRole: "viewer", groupWorkspaceId: "g", groupMemberInvocationReadOnly: true, ...(access ? { groupGuestFileAccess: access } : {}) },
    ["r2-workspace", "code-exec", "mcp-connector", "project-journal"]).availableOperations();
    expect(of()).not.toContain("Write");
    expect(of("shared_files_add_only")).toContain("Write");
    expect(of("shared_files_add_only")).not.toContain("Edit");
    expect(of("full")).toContain("Edit");
    for (const denied of ["Bash", "mcp.call", "delete_file", "project_journal.tell_session", "project_journal.say_in_project"]) expect(of("full")).not.toContain(denied);
  });

  it("adds only memory write and read when the run's memory is the shared Project's own", () => {
    const ops = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t", effectiveRole: "viewer",
      groupWorkspaceId: "g", groupMemberInvocationReadOnly: true, sharedProjectMemory: true }, ["r2-workspace", "memory"]).availableOperations();
    expect(ops).toContain("memory.remember");
    expect(ops).toContain("memory.recall");
    expect(ops).not.toContain("memory.forget");
    expect(ops).not.toContain("memory.compact");
  });

  it("exposes named-target edits and full group-file operations without shell or private workspace access", () => {
    const namedTarget = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t",
      effectiveRole: "viewer", groupWorkspaceId: "g", groupGuestFileAccess: "edit_named_target", groupGuestTargetPath: "website/homepage" },
    ["r2-workspace", "code-exec", "agent37", "mcp-connector"]);
    expect(namedTarget.availableOperations()).toContain("Edit");
    expect(namedTarget.availableOperations()).toContain("Write");
    expect(namedTarget.availableOperations()).not.toContain("delete_file");
    expect(namedTarget.availableOperations()).not.toContain("Bash");
    expect(namedTarget.availableOperations()).not.toContain("code.run_js");
    expect(namedTarget.availableOperationsGrouped().some(group => group.description.includes("website/homepage"))).toBe(true);

    const full = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t",
      effectiveRole: "viewer", groupWorkspaceId: "g", groupGuestFileAccess: "full" },
    ["r2-workspace", "code-exec", "agent37"]);
    for (const operation of ["Edit", "Write", "write_file", "delete_file", "copy_file", "move_file"]) {
      expect(full.availableOperations()).toContain(operation);
    }
    expect(full.availableOperations()).not.toContain("Bash");
    expect(full.availableOperations()).not.toContain("code.run_js");
  });

  it("limits cross-owner bot mentions to the group workspace and public web reads", async () => {
    const tools = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "host", tenantId: "t",
      projectId: "host", effectiveRole: "viewer", groupWorkspaceId: "group-1", groupMemberInvocationReadOnly: true },
      ["r2-workspace", "web-search", "business-email", "mcp-connector", "knowledge-base"]);
    const operations = tools.availableOperations();
    expect(operations).toContain("Read");
    expect(operations).toContain("search");
    expect(operations).toContain("fetch_page");
    expect(operations).not.toContain("mail.inbox");
    expect(operations).not.toContain("mcp.call");
    expect(operations).not.toContain("knowledge.search");
    expect(operations).not.toContain("Write");
    expect(operations).not.toContain("Bash");
    await expect(tools.run("mail.inbox", {})).resolves.toMatchObject({ ok: false });
  });

  it("requires an exact one-use bot-owner approval before a group guest calls a connected app", async () => {
    const hubFetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/connector-aliases")) return Response.json({ data: [] });
      if (path.endsWith("/mcp-servers")) return Response.json({ data: [{ id: "server-1", name: "billing" }] });
      if (path.endsWith("/tools/call")) return Response.json({ result: "sent" });
      return Response.json({ message: "unexpected route" }, { status: 404 });
    });
    let approvalAvailable = true;
    const params = { server: "billing", tool: "send_invoice", params: { customer_id: "c-1" } };
    const env: import("./types.js").ScriptEngineEnv = { scriptsBucket: bucket, spaceId: "s", agentId: "guest", tenantId: "t", projectId: "guest",
      userId: "caller", platformSecret: "test-secret", mcpHubWorker: { fetch: hubFetch } as unknown as Fetcher,
      effectiveRole: "viewer" as const, groupGuestOwnerApprovalRequired: true, sharedChat: true,
      connectorAccountMode: { billing: "personal" } };
    const tools = new ScriptToolSurface(env, ["mcp-connector"], { plannerScope: "project" });

    expect(tools.availableOperations()).toContain("mcp.call");
    expect(tools.availableOperations()).not.toContain("Bash");
    expect(tools.availableOperations()).not.toContain("Edit");
    await expect(tools.run("mcp.call", params)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("read-only") });
    expect(hubFetch).not.toHaveBeenCalled();

    const fastDecision = vi.fn(async () => ({ value: true, confidence: 1 }));
    env.fastDecision = { noul: fastDecision } as never;
    env.consumeGroupGuestOwnerApproval = vi.fn(async (operation, input) => {
      if (!approvalAvailable || operation !== "mcp.call" || JSON.stringify(input) !== JSON.stringify(params)) return false;
      approvalAvailable = false;
      return true;
    });
    await expect(tools.run("mcp.call", params)).resolves.toMatchObject({ ok: true, output: { result: "sent" } });
    expect(fastDecision).not.toHaveBeenCalled();
    expect(hubFetch.mock.calls.some(([request]) => request.headers.get("x-naelao-connector-scope") === "business")).toBe(true);
    const callsAfterApproval = hubFetch.mock.calls.length;
    await expect(tools.run("mcp.call", params)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("destructive_mutation_denied") });
    expect(hubFetch).toHaveBeenCalledTimes(callsAfterApproval);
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

// D09 T3-5: customers, guests and public chats get no schedule operation, whatever a page they read says.
describe("who may schedule", () => {
  const schedules = (env: object, context: object = {}) => new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t", ...env } as never, ["schedule"], context)
    .availableOperations().filter((name) => name.startsWith("schedule."));
  it("offers a viewer or a public chat none, and an owner chat all", () => {
    expect(schedules({ effectiveRole: "viewer" })).toEqual([]);
    expect(schedules({ effectiveRole: "viewer", groupMemberInvocationReadOnly: true })).toEqual([]);
    expect(schedules({}, { roomType: "public_channel" })).toEqual([]);
    expect(schedules({})).toEqual(expect.arrayContaining(["schedule.create", "schedule.wake_me", "schedule.list"]));
  });
});
