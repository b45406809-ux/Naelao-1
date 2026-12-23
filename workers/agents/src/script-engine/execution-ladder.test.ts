import { describe, expect, it, vi } from "vitest";
import { buildCodeRunner } from "./code-runner.js";
import { codeExec } from "./prebuilt/code-exec.js";
import {
  classifyExecutionRoute,
  classifyExecutionRouteWithSentry,
  requiresNativeCompilation,
  runStoredScript,
  tierLabel,
} from "./execution-ladder.js";
import { browserTextReceipt } from "./prebuilt/browser-use.js";
import { dynamicWorkflow } from "./prebuilt/dynamic-workflow.js";
import { decisionTools } from "./reasoner.js";
import { buildUniversalBody } from "../shared/ai-client.js";
import type { ScriptEngineEnv, StoredScript } from "./types.js";
import { interceptPlatformCli } from "./virtual-cli.js";

describe("Execution Ladder & Code Runner", () => {
  it("classifies the 80-command D08.M1.a corpus, including quoted false positives", () => {
    const expected = [
      ...["cat", "head", "tail", "grep", "sed", "awk", "find", "jq", "diff", "sort", "uniq", "wc", "pwd", "echo", "printf", "ls", "true", "false", "touch", "rm"]
        .flatMap((command) => [[`${command} sample`, 1], [`${command} 'make install numpy'`, 1]] as const),
      ...([["workflow run nightly", 3], ["schedule list", 3], ["browse https://example.com", 4], ["browse https://example.com --pdf", 5], ["see latest", 5],
        ["workflow cancel run-1", 3], ["schedule create daily", 3], ["browse https://example.org --visual", 5], ["browse https://example.org --screenshot", 5], ["see --crop 1,2,3,4", 5]] as const)
        .flatMap(([command, tier]) => [[command, tier], [`${command} --verbose`, tier]] as const),
      ...["node script.js", "npm test", "pnpm install", "yarn build", "git status", "python3 script.py", "pip install requests", "cargo build", "gcc main.c", "docker build ."]
        .flatMap((command) => [[command, 6], [`${command} --help`, 6]] as const),
    ];
    expect(expected).toHaveLength(80);
    for (const [command, tier] of expected) {
      expect(classifyExecutionRoute(command).tier, command).toBe(tier);
    }
    expect(classifyExecutionRoute('echo "use make install numpy"').tier).toBe(1);
    expect(classifyExecutionRoute('cat "python3 -c import pandas"').tier).toBe(1);
  });

  it("never lowers a route when a native command is added", () => {
    const commands = [
      "cat file.txt", "echo hello", "workflow run nightly", "browse https://example.com",
      "browse https://example.com --screenshot", "naelao project list",
    ];
    for (const command of commands) {
      const before = classifyExecutionRoute(command).tier;
      const after = classifyExecutionRoute(`${command} && cargo build`).tier;
      expect(after).toBeGreaterThanOrEqual(before);
    }
  });

  it("exposes only the all-CLI model action surface", () => {
    expect(decisionTools(undefined).map((tool) => tool.name)).toEqual([
      "Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Discover",
    ]);
  });
  it("classifies all six engines and sends native work straight to Tier 6", () => {
    expect(classifyExecutionRoute("cat package.json")).toMatchObject({
      tier: 1,
      engine: "sqlite_fs",
    });
    expect(classifyExecutionRoute("node script.ts")).toMatchObject({
      tier: 6,
      engine: "container",
    });
    expect(classifyExecutionRoute("workflow run nightly")).toMatchObject({
      tier: 3,
      engine: "workflow",
    });
    expect(classifyExecutionRoute("browse https://example.com")).toMatchObject({
      tier: 4,
      engine: "kitesurf",
    });
    expect(
      classifyExecutionRoute("browse https://example.com --screenshot")
    ).toMatchObject({ tier: 5, engine: "chromium" });
    expect(classifyExecutionRoute("cargo build --release")).toMatchObject({
      tier: 6,
      engine: "container",
    });
    expect(requiresNativeCompilation("npm install @tensorflow/tfjs-node")).toBe(
      true
    );
  });

  it("routes Python shell processes to the native container", () => {
    expect(
      classifyExecutionRoute('python3 -c "import math; print(math.pi)"')
    ).toMatchObject({ tier: 6 });
    expect(classifyExecutionRoute('python3 -c "import torch"')).toMatchObject({
      tier: 6,
    });
  });

  it("admits the whole shell command at the strongest required tier and reports unsupported unions", async () => {
    expect(classifyExecutionRoute("cargo build && custom-tool compile")).toMatchObject({
      tier: 6,
      engine: "container",
      reason: "command_capability_discovery_required",
    });

    const bucket = { get: vi.fn(async () => null) };
    const context = {
      env: { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", scriptsBucket: bucket, workspaceBucket: bucket, maxTier: 6 },
      commands: new Map(),
      authorizeShell: vi.fn(async () => true),
      run: vi.fn(async () => undefined),
    } as never;
    await expect(codeExec.operations.Bash!({ commands: "cargo build && custom-tool compile" }, context)).rejects.toMatchObject({
      capability_error: { code: "shell_capability_union_unsupported", capability: "custom-tool", required_tier: 6 },
    });

    await expect(codeExec.operations.Bash!({ commands: "custom-tool compile" }, context)).rejects.toMatchObject({
      capability_error: { code: "shell_capability_unavailable", capability: "custom-tool", required_tier: 6 },
    });

    expect(classifyExecutionRoute("echo $(custom-tool compile)")).toMatchObject({
      tier: 6, engine: "container", reason: "dynamic_execution_admission_required",
    });
    await expect(codeExec.operations.Bash!({ commands: "echo $(custom-tool compile)" }, context)).rejects.toMatchObject({
      capability_error: { code: "shell_capability_dynamic_execution_unsupported", required_tier: 6 },
    });
  });

  it("runs a declared Project pipeline only when one exact installation can use the selected Project image", async () => {
    const bucket = { get: vi.fn(async () => null) };
    const installation = { installationId: "install-1", contract: { id: "media", image: "media@sha256:abc", exportedBinaries: ["ffmpeg", "ffprobe"] } };
    const run = vi.fn(async () => ({ ok: true, output: { stdout: "ok" }, actual_tier: 6, engine: "container" }));
    const resolveContainerCommand = vi.fn(async (command: string) => ["ffmpeg", "ffprobe"].includes(command) ? installation : undefined);
    const authorizeShell = vi.fn(async () => true);
    const context = { env: { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", scriptsBucket: bucket,
      workspaceBucket: bucket, maxTier: 6, codeRunner: { run }, resolveContainerCommand }, commands: new Map(), authorizeShell,
      run: vi.fn(async () => undefined) } as never;

    await expect(codeExec.operations.Bash!({ commands: "ffmpeg -i 'a file.mp4' | ffprobe -v quiet" }, context)).resolves.toMatchObject({ stdout: "ok", actual_tier: 6, engine: "container" });
    expect(resolveContainerCommand.mock.calls.map(([command]) => command)).toEqual(["ffmpeg", "ffprobe"]);
    expect(authorizeShell.mock.calls.map(([call]) => call.name)).toEqual(["ffmpeg", "ffprobe"]);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: "container.extension_binary", tier: 6,
      args: { commands: "'ffmpeg' '-i' 'a file.mp4' | 'ffprobe' '-v' 'quiet'" }, projectRuntimeInstallationId: "install-1" }));
  });

  it("rejects pipelines whose binaries resolve to different installations", async () => {
    const bucket = { get: vi.fn(async () => null) };
    const resolveContainerCommand = vi.fn(async (command: string) => ({ installationId: command, contract: { id: command, image: `${command}@sha256:abc`, exportedBinaries: [command] } }));
    const run = vi.fn();
    const context = { env: { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", scriptsBucket: bucket,
      workspaceBucket: bucket, maxTier: 6, codeRunner: { run }, resolveContainerCommand }, commands: new Map(),
      authorizeShell: vi.fn(async () => true), run: vi.fn(async () => undefined) } as never;

    await expect(codeExec.operations.Bash!({ commands: "ffmpeg -i input | ffprobe" }, context)).rejects.toMatchObject({
      capability_error: { code: "shell_capability_union_unsupported", capability: "ffmpeg", required_tier: 6 },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps browse screenshots out of context until see is requested", () => {
    expect(interceptPlatformCli("browse https://example.com")).toEqual({
      operation: "browser.navigate",
      params: {
        url: "https://example.com",
        save_screenshot: true,
        accessibility_text: true,
      },
    });
    expect(interceptPlatformCli('see --crop "10,20,30,40"')).toEqual({
      operation: "browser.see",
      params: { path: "latest", crop: "10,20,30,40" },
    });
    expect(
      browserTextReceipt({
        accessibility_text: "Page",
        screenshot: "base64-secret",
        screenshot_path: "/tmp/latest.png",
      })
    ).toEqual({
      accessibility_text: "Page",
      screenshot_path: "/tmp/latest.png",
      screenshot_saved: true,
      untrusted: true,
    });
  });

  it("preserves scoped command namespaces", () => {
    expect(interceptPlatformCli("avos chore repomix-pack")?.operation).toBe(
      "avos.chore"
    );
    expect(interceptPlatformCli("ext:tree-sitter query User")?.operation).toBe(
      "ext:tree-sitter"
    );
    expect(interceptPlatformCli("auto:stripe-sync trigger")?.operation).toBe(
      "auto:stripe-sync"
    );
  });

  it("lets System One elevate an ambiguous command but never lower deterministic native work", async () => {
    const noul = vi.fn(async () => ({ kind: "noul" as const, value: true, probability: 0.91, confidence: 0.91, provider: "openrouter" as const, model: "perplexity/pplx-decider-v1.2", policyCode: "execution_native_preflight_v1" }));
    await expect(classifyExecutionRouteWithSentry("ext:opaque run", { noul })).resolves.toMatchObject({ tier: 6, engine: "container", reason: "openrouter_native_preflight", sentry: { provider: "openrouter" } });
    await expect(classifyExecutionRouteWithSentry("cargo build", { noul })).resolves.toMatchObject({ tier: 6, reason: "declared_native_command" });
    expect(noul).toHaveBeenCalledTimes(1);
  });

  it("falls back to the deterministic route when System One is unavailable", async () => {
    const noul = vi.fn(async () => { throw new Error("offline"); });
    await expect(classifyExecutionRouteWithSentry("ext:app run", { noul })).resolves.toMatchObject({ tier: 2, engine: "isolate", reason: "registered_capability" });
  });
  it("keeps native planner actions on compatibility retries", () => {
    const body = JSON.parse(buildUniversalBody({
      apiKey: "",
      gatewayOpts: { accountId: "account", gatewayId: "gateway" },
      ctx: { spaceId: "space" },
      query: { model: "model", max_tokens: 100, system: "", messages: [] },
      tools: decisionTools(undefined),
      toolChoice: "auto",
      compatibilityMode: "minimal",
    })) as { tools?: Array<{ function?: { name?: string } }>; tool_choice?: string };
    expect(body.tools?.map((tool) => tool.function?.name)).toContain("AskUser");
    expect(body.tool_choice).toBe("auto");
  });

  it("keeps planner coordination behind explicit Bash commands", () => {
    expect(interceptPlatformCli("naelao project agents list")).toEqual({
      operation: "thread.list_project_agents", params: {},
    });
    expect(interceptPlatformCli('naelao project agents consult --agent-id worker-1 --message "Check the build"')).toEqual({
      operation: "thread.consult", params: { agent_id: "worker-1", message: "Check the build" },
    });
    expect(interceptPlatformCli('naelao project agents delegate --agent-id worker-1 --task "Fix the test"')).toEqual({
      operation: "thread.delegate", params: { agent_id: "worker-1", task: "Fix the test" },
    });
    expect(interceptPlatformCli("naelao worker project_manager_worker project.create --params '{\"name\":\"Demo\"}'")).toEqual({
      operation: "delegate_to_space_worker",
      params: { worker_id: "project_manager_worker", task: { operation: "project.create", params: { name: "Demo" } } },
    });
    expect(interceptPlatformCli('naelao worker project_manager_worker project.create --params {"name":"Demo"}')).toEqual({
      operation: "delegate_to_space_worker",
      params: { worker_id: "project_manager_worker", task: { operation: "project.create", params: { name: "Demo" } } },
    });
    expect(interceptPlatformCli('naelao worker project_manager_worker project.create --params "{\"name\":\"Demo\"}"')).toEqual({
      operation: "delegate_to_space_worker",
      params: { worker_id: "project_manager_worker", task: { operation: "project.create", params: { name: "Demo" } } },
    });
  });

  it("detaches workflows with pristine context and a two-line receipt", async () => {
    const workflowRun = vi.fn(async () => ({ id: "run-123" }));
    const result = (await dynamicWorkflow.operations["workflow.run"]?.(
      { name: "nightly.ts", detach: true },
      {
        env: {
          scriptsBucket: {} as R2Bucket,
          spaceId: "s",
          projectId: "p",
          tenantId: "t",
          agentId: "a",
          orchestration: { workflowRun },
        },
        run: async () => undefined,
      }
    )) as { result: { id: string }; receipt_card: { lines: string[] } };
    expect(result.result.id).toBe("run-123");
    expect(result.receipt_card.lines).toHaveLength(2);
    expect(workflowRun).toHaveBeenCalledWith(
      "nightly.ts",
      {},
      expect.objectContaining({
        detach: true,
        maxContextTokens: 2_000,
        contextSources: ["task_payload", "target_files", "SOUL.md"],
        inheritChatHistory: false,
      })
    );
  });

  it("exposes delegated extension settings as status or owner-reviewable proposals only", async () => {
    const workflowExtensionSettings = vi.fn(async (input: unknown) => ({ accepted: input }));
    const context = { env: { scriptsBucket: {} as R2Bucket, spaceId: "space-a", projectId: "project-a", tenantId: "tenant-a", agentId: "agent-a",
      orchestration: { workflowExtensionSettings } }, run: async () => undefined } as never;
    await dynamicWorkflow.operations["workflow.extension.settings"]?.({ installation_id: "instance-a", action: "status" }, context);
    await dynamicWorkflow.operations["workflow.extension.settings"]?.({ installation_id: "instance-a", action: "propose",
      expected_active_revision: 4, expected_draft_revision: 2, changes: { greeting: "Hello" } }, context);
    expect(workflowExtensionSettings.mock.calls).toEqual([
      [{ installationId: "instance-a", action: "status" }],
      [{ installationId: "instance-a", action: "propose", expectedActiveRevision: 4, expectedDraftRevision: 2, changes: { greeting: "Hello" } }],
    ]);
    await expect(dynamicWorkflow.operations["workflow.extension.settings"]?.({ installation_id: "instance-a", action: "publish" }, context))
      .rejects.toThrow("workflow_extension_settings_proposal_invalid");
    await expect(dynamicWorkflow.operations["workflow.extension.settings"]?.({ installation_id: "../instance", action: "status" }, context))
      .rejects.toThrow("workflow_extension_installation_required");
  });

  it("validates extension IDs before routing vertical workflows", async () => {
    const context = {
      env: {
        scriptsBucket: {} as R2Bucket,
        spaceId: "s",
        projectId: "p",
        tenantId: "t",
        agentId: "a",
        orchestration: { workflowRun: vi.fn() },
      },
      run: async () => undefined,
    };

    await expect(
      dynamicWorkflow.operations["workflow.run"]?.(
        {
          name: "index.ts",
          workflow_class: "vertical_extension",
          extension_id: "legacy-plugin",
        },
        context
      )
    ).rejects.toThrow("invalid_extension_id:legacy-plugin");
  });
  it("maps tier labels accurately across all 6 tiers", () => {
    expect(tierLabel(1)).toBe("T1 direct-vfs");
    expect(tierLabel(2)).toBe("T2 v8-isolate");
    expect(tierLabel(3)).toBe("T3 workflow");
    expect(tierLabel(4)).toBe("T4 kitesurf-browser");
    expect(tierLabel(5)).toBe("T5 chromium-browser");
    expect(tierLabel(6)).toBe("T6 container-sandbox");
  });

  it("never replays a failed browser operation on another engine", async () => {
    const requests: Request[] = [];
    const browserWorker = { fetch: async (request: Request) => { requests.push(request); return Response.json({ ok: false, error_code: "provider_failed" }, { status: 400 }); } };
    const result = await buildCodeRunner({ browserWorker, platformSecret: "secret", authorizeBrowser: async () => true }).run({
      name: "browser-use.navigate", code: "", tier: 4, args: { url: "https://example.com" }, spaceId: "s1", agentId: "a1", tenantId: "t1", userId: "u1", runId: "run", maxTier: 6,
    });
    expect(result).toMatchObject({ ok: false, error: "provider_failed" });
    expect(requests).toHaveLength(1);
    expect(JSON.parse(await requests[0]!.clone().text()).pixelAccurate).toBe(false);
  });

  it("forwards the requested text page and reports the page position to the model", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const browserWorker = { fetch: async (request: Request) => {
      bodies.push(await request.json() as Record<string, unknown>);
      return Response.json({ ok: true, engine_used: "kitesurf", result: { schema: 1, sessionId: "s", revision: "r", engine: "kitesurf", url: "https://example.com/",
        title: "t", text: "x".repeat(4_500), textPage: { page: 2, pages: 3 }, elements: [], untrusted: true, capturedAt: 1, expiresAt: Date.now() + 30_000,
        features: { interactive: false, pixelAccurate: false, persistentLogin: false } } });
    } };
    const result = await buildCodeRunner({ browserWorker, platformSecret: "secret", authorizeBrowser: async () => true }).run({
      name: "browser-use.observe", code: "", tier: 4, args: { url: "https://example.com", session_id: "s", page: 2 }, spaceId: "s1", agentId: "a1", tenantId: "t1", userId: "u1", runId: "run", maxTier: 6,
    });
    expect(bodies[0]).toMatchObject({ page: 2 });
    expect(result.ok).toBe(true);
    expect(result.output).toMatchObject({ text_page: 2, text_pages: 3 });
    expect(String((result.output as Record<string, unknown>).accessibility_text)).toHaveLength(4_000);
  });

  it("auto-elevates directly to Chromium when screenshots or WebGL are required", async () => {
    const calls = [];
    const mockBrowserWorker = {
      fetch: vi.fn(async (req) => {
        const body = await req.json();
        calls.push(body.pixelAccurate ? "chromium" : "kitesurf");
        return Response.json({ ok: true, result: { schemaVersion: 1, sessionId: "browser-session", revision: "revision", url: "https://example.com", text: "Page", elements: [], screenshot: { path: "latest", expiresAt: Date.now() + 30000 } } });
      }),
    };

    const runner = buildCodeRunner({
      browserWorker: mockBrowserWorker,
      platformSecret: "secret",
      authorizeBrowser: async () => true,
    });

    const res = await runner.run({
      name: "browser-use.screenshot",
      code: "",
      tier: 4,
      args: { url: "https://example.com", needsScreenshot: true },
      spaceId: "s1",
      agentId: "a1",
      tenantId: "t1", userId: "u1", runId: "run", maxTier: 6,
    });

    expect(calls).toEqual(["chromium"]);
    expect(res.ok).toBe(true);
  });

  it("blocks browser and cloud container egress for air-gapped spaces", async () => {
    const browserWorker = { fetch: vi.fn(async () => Response.json({ ok: true })) };
    const toolSandbox = {
      idFromName: vi.fn(() => ({ toString: () => "sandbox" })),
      get: vi.fn(() => ({ fetch: vi.fn(async () => Response.json({ ok: true })) })),
    };
    const runner = buildCodeRunner({ airGappedOnly: true, browserWorker, toolSandbox: toolSandbox as never, authorizeContainer: async () => true });

    const browser = await runner.run({ name: "scrape", code: "", tier: 4, args: { url: "https://example.com" }, spaceId: "s1", agentId: "a1", tenantId: "t1" });
    const container = await runner.run({ name: "Bash", code: "curl https://example.com", tier: 6, args: {}, spaceId: "s1", agentId: "a1", tenantId: "t1", userId: "u1", runId: "run" });

    expect(browser).toMatchObject({ ok: false, error: expect.stringContaining("compliance_violation") });
    expect(container).toMatchObject({ ok: false, error: expect.stringContaining("local workstation") });
    expect(browserWorker.fetch).not.toHaveBeenCalled();
    expect(toolSandbox.get).not.toHaveBeenCalled();
  });

  it("addresses speculative Tier 6 runs by the Project runtime while retaining branch scope", async () => {
    const ids: string[] = [];
    const toolSandbox = {
      idFromName: vi.fn((name: string) => {
        ids.push(name);
        return { toString: () => name };
      }),
      get: vi.fn(() => ({ fetch: vi.fn(async () => Response.json({ ok: true, result: "done" })) })),
    };
    const runner = buildCodeRunner({ toolSandbox: toolSandbox as never, authorizeContainer: async () => true, platformSecret: "secret" });

    const result = await runner.run({
      name: "Bash",
      code: "echo candidate",
      tier: 6,
      args: { commands: "echo candidate" },
      spaceId: "s1",
      agentId: "a1",
      tenantId: "t1",
      projectId: "p1",
      workspaceBranch: "race/task/model-a", userId: "u1", runId: "run", maxTier: 6,
    });

    expect(result.ok).toBe(true);
    expect(ids).toEqual(["sandbox:s1:p1"]);
  });

  it("preserves a host-supplied execution identity for sandbox reconciliation", async () => {
    const requests: Request[] = [];
    const toolSandbox = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: vi.fn(async (request: Request) => {
        requests.push(request);
        return Response.json({ ok: true, result: { exit_code: 0 } });
      }) }),
    };
    const runner = buildCodeRunner({ toolSandbox: toolSandbox as never, authorizeContainer: async () => true, platformSecret: "secret" });

    const result = await runner.run({ name: "Bash", code: "npm test", tier: 6, args: { commands: "npm test" },
      tenantId: "t1", spaceId: "s1", projectId: "p1", agentId: "a1", userId: "u1", runId: "validation-run",
      executionId: "validation-worker-attempt-1", workspaceBranch: "race/manual-validation/abc", maxTier: 6 });

    expect(result.ok).toBe(true);
    expect(requests.map(request => new URL(request.url).pathname)).toEqual(["/prewarm", "/exec"]);
    for (const request of requests) expect(JSON.parse(request.headers.get("x-naelao-container-scope")!).executionId).toBe("validation-worker-attempt-1");
  });

  it("forwards the pinned coordinator head in the authenticated worker runtime scope", async () => {
    const requests: Request[] = [];
    const toolSandbox = { idFromName: (name: string) => name, get: () => ({ fetch: vi.fn(async (request: Request) => {
      requests.push(request); return Response.json({ ok: true, result: { exit_code: 0 } });
    }) }) };
    const runner = buildCodeRunner({ toolSandbox: toolSandbox as never, authorizeContainer: async () => true, platformSecret: "secret" });
    const result = await runner.run({ name: "Bash", code: "npm test", tier: 6, args: { commands: "npm test" },
      tenantId: "t1", spaceId: "s1", projectId: "p1", agentId: "a1", userId: "u1", runId: "run",
      workspaceBranch: "workers/task-a", workspaceRevision: 9, workspaceManifestHash: "c".repeat(64), maxTier: 6 });
    expect(result.ok).toBe(true);
    expect(JSON.parse(requests[0]!.headers.get("x-naelao-container-scope")!)).toMatchObject({
      workspaceBranch: "workers/task-a", workspaceRevision: 9, workspaceManifestHash: "c".repeat(64),
    });
  });

  it("rehydrates lockfiles through the signed, branch-scoped sandbox protocol", async () => {
    const requests: Request[] = [];
    const stub = { fetch: vi.fn(async (request: Request) => {
      requests.push(request);
      return Response.json({ ok: true, result: { restored: true } });
    }) };
    const runner = buildCodeRunner({ toolSandbox: { idFromName: (name: string) => name, get: () => stub } as never,
      authorizeContainer: async () => true, platformSecret: "secret" });
    const result = await runner.run({ name: "Bash", code: "npm test", tier: 6, args: { commands: "npm test" },
      tenantId: "t1", spaceId: "s1", projectId: "p1", agentId: "a1", userId: "u1", runId: "run",
      workspaceBranch: "workers/lockfile", maxTier: 6,
      containerOptions: { lockfiles: { "package-lock.json": "{}" } } });

    expect(result.ok).toBe(true);
    expect(requests.map(request => new URL(request.url).pathname)).toEqual(["/prewarm", "/workspace/rehydrate", "/exec"]);
    for (const request of requests) {
      expect(request.headers.get("x-naelao-internal-token")).toBeTruthy();
      expect(JSON.parse(request.headers.get("x-naelao-container-scope") ?? "{}")).toMatchObject({ workspaceBranch: "workers/lockfile" });
    }
    expect(await requests[1]!.clone().json()).toMatchObject({ lockfiles: { "package-lock.json": "{}" }, workspaceBranch: "workers/lockfile" });
  });

  it("returns a controlled error for an invalid workspace branch", async () => {
    const toolSandbox = { idFromName: vi.fn(), get: vi.fn() };
    const result = await buildCodeRunner({ toolSandbox: toolSandbox as never, authorizeContainer: async () => true }).run({
      name: "Bash", code: "true", tier: 6, args: { commands: "true" }, tenantId: "t1", spaceId: "s1", projectId: "p1",
      agentId: "a1", userId: "u1", runId: "run", maxTier: 6, workspaceBranch: "../escape",
    });
    expect(result).toMatchObject({ ok: false, error: "container_workspace_branch_invalid" });
    expect(toolSandbox.get).not.toHaveBeenCalled();
  });

  it("dispatches durable workflow scripts via workflowRunner", async () => {
    const startMock = vi.fn(async () => ({ id: "wf-123" }));
    const env = {
      scriptsBucket: {},
      spaceId: "s1",
      agentId: "a1",
      tenantId: "t1",
      workflowRunner: {
        start: startMock,
        status: vi.fn(),
      },
    };

    const script = {
      metadata: {
        name: "sync-job",
        version: 1,
        domain: "orchestration",
        description: "cron job",
        tags: [],
        fingerprint_schema: {},
        preconditions: [],
        parameters: [],
        calls: [],
        requires_tier: 3,
        runtime: "workflow",
        success_count: 0,
        failure_count: 0,
        patch_history: [],
        stability_score: 1,
        origin: "prebuilt",
        created_at: Date.now(),
        updated_at: Date.now(),
      },
      code: "export async function run() {}",
    };

    const res = await runStoredScript(env, script, { foo: "bar" });
    expect(startMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "sync-job" })
    );
    expect(res.ok).toBe(true);
    expect(res.output).toMatchObject({
      workflow_id: "wf-123",
      status: "started",
    });
  });
  it("routes Project container-tagged stored scripts through the selected main image", async () => {
    const image = "registry.cloudflare.com/" + "1".repeat(32) + "/native-tools@sha256:" + "a".repeat(64);
    const run = vi.fn(async () => ({ ok: true, output: "ok", tier: 6, actual_tier: 6, engine: "container", duration_ms: 1, tokens_used: 0 }));
    const env = { scriptsBucket: {}, spaceId: "s1", projectId: "p1", agentId: "a1", tenantId: "t1", userId: "u1",
      codeRunner: { run } } as unknown as ScriptEngineEnv;
    const script = { metadata: { name: "native-job", requires_tier: 6, container_image: image, container_installation_id: "install-a" },
      code: "export async function run() {}" } as StoredScript;

    const result = await runStoredScript(env, script, {});

    expect(result.ok).toBe(true);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", projectRuntimeInstallationId: "install-a", projectRuntimeImage: image }));
    expect(run.mock.calls[0]?.[0]).not.toHaveProperty("containerImage");
    expect(run.mock.calls[0]?.[0]).not.toHaveProperty("installationId");
  });
  it("rejects Project image-tagged stored scripts without an active installation identity", async () => {
    const run = vi.fn();
    const env = { scriptsBucket: {}, spaceId: "s1", projectId: "p1", agentId: "a1", tenantId: "t1", userId: "u1",
      codeRunner: { run } } as unknown as ScriptEngineEnv;
    const script = { metadata: { name: "native-job", requires_tier: 6, container_image: "runtime@sha256:" + "a".repeat(64) },
      code: "export async function run() {}" } as StoredScript;

    const result = await runStoredScript(env, script, {});

    expect(result).toMatchObject({ ok: false, error: "project_extension_installation_required" });
    expect(run).not.toHaveBeenCalled();
  });
});
