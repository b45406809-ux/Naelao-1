import { describe, expect, it } from "vitest";
import { summarizeExtensionForActivation } from "../../workers/spaces/src/extension-activation-summary.js";

// Minimal manifest shape; the summary must read only the declared disclosure fields.
function manifest(extra: Record<string, unknown> = {}, bundle: Record<string, unknown> = {}) {
  return {
    capabilityRequirements: ["storage", "network", "storage"],
    declaredPermissions: ["storage:*", "alarms", "storage:*"],
    bundle: {
      primitives: [
        {
          kind: "workflow", id: "zeta", capabilityRequirements: ["network", "network"],
          permissions: [{ scope: "installation", resource: "objects", actions: ["write", "read"] }],
          handlerSource: "export default () => secret()", storageSchema: { table: "private" },
        },
        {
          kind: "gadget", id: "alpha", capabilityRequirements: [],
          permissions: [], resources: { cpuCores: 1, memoryMb: 256, timeoutSeconds: 30 },
        },
      ],
      connections: [{ id: "crm", provider: "acme", purpose: "sync", required: true, secretValue: "sk_test_should_not_leak" }],
      knowledge: [{ id: "kb-1", purpose: "faq", access: "read" }],
      workerRoles: [{ id: "triage", execution: "background", invocation: "event", primitiveIds: ["zeta", "alpha"],
        gadgetActions: [{ gadgetId: "g2", operations: ["write", "read"], tables: ["b", "a"] }] }],
      ...bundle,
    },
    ...extra,
  } as never;
}

describe("extension activation disclosure (D17 E1.a / E1.b)", () => {
  it("returns empty disclosure for an extension without a bundle", () => {
    expect(summarizeExtensionForActivation({ capabilityRequirements: [], declaredPermissions: [] } as never)).toEqual({
      primitives: [], capabilities: [], permissions: [], commands: [], background_jobs: [], widgets: [],
      connections: [], knowledge: [], shared_filesystem: [], worker_roles: [],
    });
  });

  it("dedupes and sorts capabilities, permissions and primitives for a stable install preview", () => {
    const summary = summarizeExtensionForActivation(manifest());
    expect(summary.capabilities).toEqual(["network", "storage"]);
    expect(summary.permissions).toEqual(["alarms", "storage:*"]);
    expect(summary.primitives.map(primitive => `${primitive.kind}:${primitive.id}`)).toEqual(["gadget:alpha", "workflow:zeta"]);
    expect(summary.primitives[1]!.capabilities).toEqual(["network"]);
  });

  it("flattens every declared grant into scope, resource and action so no action is hidden", () => {
    const summary = summarizeExtensionForActivation(manifest());
    expect(summary.primitives[1]!.permissions).toEqual(["installation:objects:read", "installation:objects:write"]);
    expect(summary.primitives[1]!.permission_grants).toEqual([
      { scope: "installation", resource: "objects", action: "read" },
      { scope: "installation", resource: "objects", action: "write" },
    ]);
  });

  it("never discloses handler source, storage schemas or connection secret values", () => {
    const text = JSON.stringify(summarizeExtensionForActivation(manifest()));
    expect(text).not.toContain("export default");
    expect(text).not.toContain("secret()");
    expect(text).not.toContain("private");
    expect(text).not.toContain("sk_test_should_not_leak");
    expect(text).not.toContain("handlerSource");
  });

  it("sorts worker-role gadget tables and carries resource limits for the primitive", () => {
    const summary = summarizeExtensionForActivation(manifest());
    expect(summary.worker_roles[0]!.primitive_ids).toEqual(["alpha", "zeta"]);
    expect(summary.worker_roles[0]!.gadget_actions).toEqual([{ gadget_id: "g2", operations: ["read", "write"], tables: ["a", "b"] }]);
    expect(summary.primitives[0]!.resources).toEqual({ cpu_cores: 1, memory_mb: 256, timeout_seconds: 30 });
  });
});
