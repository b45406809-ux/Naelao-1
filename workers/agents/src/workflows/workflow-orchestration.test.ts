import { createDocumentSummaryWorkflowSource } from "@naelao/agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { createWorkflowHooks } from "./workflow-orchestration.js";

describe("container work inside durable workflows", () => {
  it("rechecks project membership and forwards delegated settings status and draft proposals", async () => {
    const requests: Request[] = [];
    const env = {
      PLATFORM_SECRET: "workflow-settings-secret",
      SCRIPTS_R2: { get: vi.fn(async () => ({ size: 0, text: async () => "" })) },
      SPACES_WORKER: { fetch: vi.fn(async (request: Request) => {
        requests.push(request);
        const path = new URL(request.url).pathname;
        if (path === "/spaces/space-a/members") return Response.json({ data: [{ user_id: "owner-a", role: "owner" }] });
        if (path === "/spaces/space-a/projects/project-a/assistant-access") return Response.json({ effective_role: "owner", authorization_revision: 1 });
        if (path === "/spaces/space-a/workflow-installations/instance-a") return Response.json({ instance: {
          instance_id: "instance-a", tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", status: "active",
        } });
        return Response.json(path.endsWith("settings-proposals")
          ? { active_revision: 4, draft_revision: 2, approval_required: true }
          : { error_code: "unexpected_route" }, { status: path.endsWith("settings-proposals") ? 200 : 404 });
      }) },
    };
    const hooks = createWorkflowHooks(env as never, { tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a",
      agentId: "agent-a", actorId: "owner-a" }, "parent", { availableOperations: () => [], create: vi.fn() } as never);

    await expect(hooks.workflowExtensionSettings?.({ installationId: "instance-a", action: "status" })).resolves.toMatchObject({
      active_revision: 4, draft_revision: 2, approval_required: true,
    });
    await hooks.workflowExtensionSettings?.({ installationId: "instance-a", action: "propose", expectedActiveRevision: 4,
      expectedDraftRevision: 2, changes: { greeting: "Hello" } });
    const proposals = requests.filter(request => new URL(request.url).pathname.endsWith("settings-proposals"));
    expect(proposals.map(request => request.method)).toEqual(["GET", "POST"]);
    expect(proposals[1]?.headers.get("x-naelao-agent-id")).toBe("agent-a");
    expect(proposals[1]?.headers.get("x-naelao-role")).toBe("owner");
    await expect(proposals[1]?.json()).resolves.toEqual({ expected_active_revision: 4, expected_draft_revision: 2, changes: { greeting: "Hello" } });

    const noProject = createWorkflowHooks(env as never, { tenantId: "tenant-a", spaceId: "space-a", agentId: "agent-a", actorId: "owner-a" },
      "parent", { availableOperations: () => [], create: vi.fn() } as never);
    await expect(noProject.workflowExtensionSettings?.({ installationId: "instance-a", action: "status" }))
      .rejects.toThrow("workflow_extension_settings_project_required");
  });

  it("allows only explicitly declared bounded shell execution capabilities", async () => {
    const tools = {
      availableOperations: () => [
        "code.execute_bash",
        "Bash",
        "code.execute_python",
      ],
      create: vi.fn(async () => undefined),
    };
    const hooks = createWorkflowHooks(
      {} as never,
      {
        tenantId: "tenant",
        spaceId: "space",
        projectId: "project",
        agentId: "agent",
        actorId: "owner",
      },
      "parent",
      tools as never
    );
    await expect(
      hooks.workflowCreate?.(
        "price-check",
        "export async function execute(step,ctx){ return await ctx.tools.call('analyze','code.execute_bash',{commands:'python3 analyze.py'}); }",
        { capabilities: ["code.execute_bash"] }
      )
    ).resolves.toEqual({ id: "price-check" });
    expect(tools.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "price-check",
        metadata: expect.objectContaining({
          runtime: "workflow",
          code_capabilities: ["code.execute_bash"],
        }),
      })
    );
    await expect(
      hooks.workflowCreate?.(
        "unsafe",
        "export async function execute(){ return null; }",
        { capabilities: ["Bash"] }
      )
    ).rejects.toThrow("workflow_capability_not_installed");
    await expect(
      hooks.workflowCreate?.(
        "unsafe-js",
        "export async function execute(){ return null; }",
        { capabilities: ["code.run_js"] }
      )
    ).rejects.toThrow("workflow_capability_not_installed");
  });

  it("lets an FDE compose partition and specialist summary tools into a declared workflow", async () => {
    const tools = {
      availableOperations: () => ["document.partition", "document.summarize"],
      create: vi.fn(async () => undefined),
    };
    const hooks = createWorkflowHooks(
      {} as never,
      {
        tenantId: "tenant",
        spaceId: "space",
        projectId: "project",
        agentId: "agent",
        actorId: "owner",
      },
      "parent",
      tools as never
    );
    await expect(
      hooks.workflowCreate?.(
        "document-review",
        createDocumentSummaryWorkflowSource(),
        {
          capabilities: ["document.partition", "document.summarize"],
        }
      )
    ).resolves.toEqual({ id: "document-review" });
    expect(tools.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "document-review",
        metadata: expect.objectContaining({
          runtime: "workflow",
          code_capabilities: ["document.partition", "document.summarize"],
        }),
      })
    );
  });

  it("lists active project installations without leaking other project or Space-shared packages", async () => {
    const fetch = vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/spaces/space/members")
        return Response.json({ data: [{ user_id: "member", role: "member" }] });
      if (url.pathname === "/spaces/space/projects/project/assistant-access")
        return Response.json({ effective_role: "editor", authorization_revision: 1 });
      if (url.pathname === "/spaces/space/container-installations")
        return Response.json({
          installations: [
            {
              instance: {
                instance_id: "install-a",
                project_id: "project",
                scope: "PROJECT_BOUND",
                status: "active",
              },
              manifest: {
                id: "ext_trade",
                type: "extension",
                declaredPermissions: [],
                capabilityRequirements: ["workflow.run"],
                gadgets: [],
                daemons: [],
                commands: [],
                dependencies: [{ extensionId: "ext_catalog", version: "2.1.0", manifestSha256: "a".repeat(64) }],
                bundle: {
                  schemaVersion: "1.0",
                  kind: "extension_bundle",
                  id: "ext_trade",
                  version: "1.2.0",
                  primitives: [
                    { schemaVersion: "1.0", kind: "canvas", id: "mentor_console", version: "1.2.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./mentor.ts", dynamicPage: false },
                    { schemaVersion: "1.0", kind: "gadget", id: "trade_journal", version: "1.2.0", permissions: [], capabilityRequirements: [], lifecycle: {}, scope: "PROJECT_BOUND" },
                    {
                      schemaVersion: "1.0",
                      kind: "workflow",
                      id: "place_order",
                      version: "1.2.0",
                      permissions: [],
                      capabilityRequirements: [],
                      lifecycle: {},
                      executionMode: "interactive",
                      entry: "./place-order.ts",
                      steps: [],
                      toolNames: ["orders.place"],
                    },
                  ],
                  workerRoles: [
                    {
                      id: "order_worker",
                      principal: "project_member",
                      invocation: "workflow_step",
                      execution: "worker",
                      entry: "./place-order.ts",
                      primitiveIds: ["place_order"],
                    },
                  ],
                },
              },
            },
            {
              instance: {
                instance_id: "install-canvas",
                project_id: "project",
                scope: "PROJECT_SHARED",
                status: "active",
              },
              manifest: {
                id: "ext_dashboard",
                type: "extension",
                declaredPermissions: [],
                capabilityRequirements: ["canvas.view"],
                gadgets: [],
                daemons: [],
                commands: [],
                bundle: {
                  schemaVersion: "1.0",
                  kind: "extension_bundle",
                  id: "ext_dashboard",
                  version: "1.0.0",
                  primitives: [
                    { schemaVersion: "1.0", kind: "canvas", id: "dashboard", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./dashboard.ts", dynamicPage: false },
                  ],
                },
              },
            },
            {
              instance: {
                instance_id: "install-space-shared",
                project_id: null,
                scope: "SPACE_SHARED",
                status: "active",
              },
              manifest: {
                id: "ext_space_service",
                type: "extension",
                declaredPermissions: [],
                capabilityRequirements: ["canvas.view"],
                gadgets: [],
                daemons: [],
                commands: [],
                bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_space_service", version: "1.0.0", primitives: [
                  { schemaVersion: "1.0", kind: "canvas", id: "space_dashboard", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./dashboard.ts", dynamicPage: false },
                ] },
              },
            },
            {
              instance: {
                instance_id: "install-malformed",
                project_id: "project",
                scope: "PROJECT_BOUND",
                status: "active",
              },
              manifest: { id: "ext_malformed" },
            },
            {
              instance: {
                instance_id: "install-b",
                project_id: "other",
                scope: "PROJECT_BOUND",
                status: "active",
              },
              manifest: {
                id: "ext_other",
                type: "extension",
                declaredPermissions: [],
                capabilityRequirements: ["canvas.view"],
                gadgets: [],
                daemons: [],
                commands: [],
                bundle: {
                  schemaVersion: "1.0",
                  kind: "extension_bundle",
                  id: "ext_other",
                  version: "1.0.0",
                  primitives: [
                    { schemaVersion: "1.0", kind: "canvas", id: "private", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./private.ts", dynamicPage: false },
                  ],
                },
              },
            },
          ],
        });
      return new Response("", { status: 404 });
    });
    const bucket = { get: async () => ({ size: 2, text: async () => "{}" }) };
    const env = {
      PLATFORM_SECRET: "secret",
      SPACES_WORKER: { fetch },
      SCRIPTS_R2: bucket,
    };
    const hooks = createWorkflowHooks(
      env as never,
      {
        tenantId: "tenant",
        spaceId: "space",
        projectId: "project",
        agentId: "agent",
        actorId: "member",
      },
      "parent",
      {} as never
    );
    await expect(hooks.workflowListExtensions?.()).resolves.toEqual([
      {
        extensionId: "ext_trade",
        version: "1.2.0",
        installationId: "install-a",
        scope: "PROJECT_BOUND",
        status: "active",
        workflowRuntime: "Cloudflare Workflows",
        dependencyPins: [{ extensionId: "ext_catalog", version: "2.1.0", manifestSha256: "a".repeat(64) }],
        parts: [
          { id: "mentor_console", kind: "canvas" },
          { id: "trade_journal", kind: "gadget" },
          { id: "place_order", kind: "workflow" },
        ],
        workflows: [
          {
            id: "place_order",
            entry: "./place-order.ts",
            toolNames: ["orders.place"],
            workerRoles: [
              {
                id: "order_worker",
                principal: "project_member",
                invocation: "workflow_step",
                execution: "worker",
                entry: "./place-order.ts",
              },
            ],
          },
        ],
      },
      {
        extensionId: "ext_dashboard",
        version: "1.0.0",
        installationId: "install-canvas",
        scope: "PROJECT_SHARED",
        status: "active",
        workflowRuntime: null,
        dependencyPins: [],
        parts: [{ id: "dashboard", kind: "canvas" }],
        workflows: [],
      },
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rejects an oversized scheduled-job response", async () => {
    const tools = { availableOperations: () => [], create: vi.fn() };
    const hooks = createWorkflowHooks({
      PLATFORM_SECRET: "test-secret",
      SPACES_WORKER: { fetch: async () => new Response(new Uint8Array(64 * 1024 + 1)) },
    } as never, { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", actorId: "owner" }, "parent", tools as never);
    await expect(hooks.workflowSchedule?.("nightly", "0 0 * * *")).rejects.toThrow();
  });
});
