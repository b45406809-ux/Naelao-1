import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { describeExtensionAccess } from "./extension-access.js";
import { createExtensionResourceClient, createLocalExtensionResourceHarness, digestExtensionManifest, findUnsupportedExtensionResources, isSharedFilesystemPathAllowed,
  parseExtensionBundle, parseExtensionPrimitive, resolveExtensionDependencyClosure, resolveExtensionJobResourceRequest, resolveExtensionKnowledgeResourceRequest, resolveExtensionStructuredDataRequest,
  validateExtensionManifest, validateExtensionSettingsValues } from "./extensions.js";

const valid = { id: "ext_safe", type: "extension", declaredPermissions: ["repo.read"], capabilityRequirements: ["repo.read"], gadgets: [], daemons: [], commands: [] };
function objectWorkflowBundle(id = valid.id) {
  return { schemaVersion: "1.0", kind: "extension_bundle", id, version: "1.0.0", primitives: [
    { schemaVersion: "1.0", kind: "workflow", id: "resource_workflow", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      executionMode: "headless", entry: "./resource.ts", steps: ["resource"], toolNames: ["extension.resource.objects"] },
  ], workerRoles: [{ id: "resource_role", principal: "project_member", invocation: "workflow_step", execution: "worker",
    entry: "./resource.ts", primitiveIds: ["resource_workflow"] }] };
}
function jobWorkflowBundle(id = valid.id, recursiveTarget = false) {
  return { schemaVersion: "1.0", kind: "extension_bundle", id, version: "1.0.0", primitives: [
    { schemaVersion: "1.0", kind: "workflow", id: "request_jobs", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      executionMode: "headless", entry: "./request.ts", steps: ["enqueue"], toolNames: ["extension.resource.jobs"] },
    { schemaVersion: "1.0", kind: "workflow", id: "process_job", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      executionMode: "headless", entry: "./process.ts", steps: ["process"], toolNames: recursiveTarget ? ["extension.resource.jobs"] : [] },
  ], workerRoles: [
    { id: "request_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./request.ts", primitiveIds: ["request_jobs"] },
    { id: "process_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./process.ts", primitiveIds: ["process_job"] },
  ] };
}
function jobsRequirement(maxBytesPerOperation = 1024) {
  return { id: "background", kind: "jobs", apiVersion: "1.0", scope: "project", binding: { workflowIds: ["process_job"] },
    operations: [
      { id: "enqueue", input: { schemaVersion: "1.0", fields: { workflowId: { type: "string", required: true, maxLength: 64 },
        paramsJson: { type: "string", maxLength: maxBytesPerOperation }, deadlineSeconds: { type: "number", minimum: 1, maximum: 3600 } } },
        output: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 }, status: { type: "string", required: true, maxLength: 16 } } },
        idempotency: "required", meteringUnit: "job" },
      { id: "status", input: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 } } },
        output: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 },
          status: { type: "string", required: true, maxLength: 16 }, attempt: { type: "number", required: true, minimum: 0, maximum: 5 } } },
        idempotency: "none", meteringUnit: "request" },
    ], limits: { requestsPerMinute: 2, maxConcurrent: 1, maxBytesPerOperation } };
}
describe("immutable extension kernel", () => {
  it("accepts versioned provider-neutral offers and rejects writes or widened scope", () => {
    const commerce = { version: 1, offers: [{ id: "bread_101", name: "Bread basics", description: "Lessons", priceCents: 4900, billing: "once" }] };
    const gadget = { schemaVersion: "1.0", kind: "gadget", id: "store", version: "1.0.0", permissions: [],
      capabilityRequirements: ["extension.commerce.offer"], lifecycle: {}, scope: "PROJECT_BOUND", commerce };
    const parsed = parseExtensionPrimitive(gadget);
    const parsedGadget = parsed as typeof gadget;
    expect(parsed).toMatchObject({ kind: "gadget", scope: "PROJECT_BOUND", commerce });
    expect(Object.keys(parsedGadget.commerce.offers[0]!).sort()).toEqual(["billing", "description", "id", "name", "priceCents"]);
    expect(JSON.stringify(parsedGadget.commerce)).not.toMatch(/orders|charges|refunds|grants|checkout/i);
    expect(() => parseExtensionPrimitive({ ...gadget, commerce: { ...commerce, extra: true } })).toThrow("invalid_extension_commerce");
    expect(() => parseExtensionPrimitive({ ...gadget, commerce: { version: 1, offers: [{ ...commerce.offers[0], hostOrderId: "order_1" }] } }))
      .toThrow("invalid_extension_commerce_offer");
    expect(() => parseExtensionPrimitive({ ...gadget, scope: "PROJECT_SHARED" })).toThrow("commerce_project_bound_required");
    expect(() => parseExtensionPrimitive({ ...gadget, capabilityRequirements: [] })).toThrow("commerce_offer_capability_required");
    expect(() => parseExtensionPrimitive({ ...gadget, commerce: { version: 1, offers: [commerce.offers[0], commerce.offers[0]] } }))
      .toThrow("invalid_extension_commerce_offer");
    expect(() => parseExtensionPrimitive({ ...gadget, commerce: { version: 1, offers: [{ ...commerce.offers[0], priceCents: 99 }] } }))
      .toThrow("invalid_extension_commerce_offer");
  });
  it("declares versioned shared records and requires a shared read grant for their events", () => {
    const source = { schemaVersion: "1.0", kind: "gadget", id: "store", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE products(id TEXT PRIMARY KEY, name TEXT NOT NULL)", shared: ["products"],
      recordTypes: [{ typeId: "naelao.product@1", table: "products", fields: ["id", "name"] }] };
    const consumer = { schemaVersion: "1.0", kind: "canvas", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: ["extension.gadget.read"], lifecycle: {},
      layout: "DualPane.DataGrid", component: "./catalog.tsx", dynamicPage: false,
      gadgetReads: [{ gadgetId: "products", from: "ext_store", tables: ["products"], events: true,
        recordTypes: [{ typeId: "naelao.product@1", table: "products", fields: ["id", "name"] }] }] };
    expect(parseExtensionPrimitive(source)).toMatchObject({ recordTypes: [{ typeId: "naelao.product@1", table: "products" }] });
    expect(parseExtensionPrimitive(consumer)).toMatchObject({ gadgetReads: [{ events: true }] });
    const readerManifest = validateExtensionManifest({ ...valid, id: "ext_reader", capabilityRequirements: ["extension.gadget.read"], bundle: {
      schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [consumer], workerRoles: [],
    } });
    expect(describeExtensionAccess(readerManifest).find(item => item.kind === "shared_reads")?.values)
      .toEqual(["ext_store: naelao.product@1 (id, name); change events"]);
    expect(() => parseExtensionPrimitive({ ...source, recordTypes: [{ ...source.recordTypes[0], fields: ["id", "id"] }] }))
      .toThrow("invalid_shared_record_field");
    expect(() => parseExtensionPrimitive({ ...source, recordTypes: [{ ...source.recordTypes[0], extra: true }] }))
      .toThrow("unknown_field:extra");
    expect(() => parseExtensionPrimitive({ ...source, recordTypes: [{ ...source.recordTypes[0], table: "private_records" }] }))
      .toThrow("invalid_shared_record_table");
    expect(() => parseExtensionPrimitive({ ...consumer, gadgetReads: [{ gadgetId: "products", tables: ["products"], events: true }] }))
      .toThrow("canvas_gadget_events_require_shared_source");
  });
  it("pins a per-install shared-record approval to the exact publisher type and read mode", () => {
    const reader = { schemaVersion: "1.0", kind: "canvas", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: ["extension.gadget.read"], lifecycle: {},
      layout: "DualPane.DataGrid", component: "./catalog.tsx", dynamicPage: false,
      gadgetReads: [{ gadgetId: "products", from: "ext_store", tables: ["products"], events: true,
        recordTypes: [{ typeId: "naelao.product@1", table: "products", fields: ["id", "name"] }] }] };
    const requirement = { id: "store_records", kind: "shared_records", apiVersion: "1.0", scope: "project",
      binding: { from: "ext_store", gadgetId: "products", typeId: "naelao.product@1", table: "products", fields: ["id", "name"] },
      operations: ["read", "events"].map(id => ({ id, input: { schemaVersion: "1.0", fields: {} },
        output: { schemaVersion: "1.0", fields: {} }, idempotency: "none", meteringUnit: "request" })),
      limits: { requestsPerMinute: 60, maxConcurrent: 4, maxBytesPerOperation: 32768 } };
    const manifest = validateExtensionManifest({ ...valid, id: "ext_reader", capabilityRequirements: ["extension.gadget.read"], resourceRequirements: [requirement], bundle: {
      schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [reader], workerRoles: [],
    } });
    expect(manifest.resourceRequirements?.[0]?.binding).toEqual(requirement.binding);
    expect(findUnsupportedExtensionResources(manifest.resourceRequirements!)).toEqual([]);
    expect(() => validateExtensionManifest({ ...valid, id: "ext_reader", capabilityRequirements: ["extension.gadget.read"],
      resourceRequirements: [{ ...requirement, binding: { ...requirement.binding, fields: ["id", "private_notes"] } }], bundle: {
        schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [reader], workerRoles: [],
      } })).toThrow("shared_records_binding_exceeds_signed_canvas_read");
    expect(() => validateExtensionManifest({ ...valid, resourceRequirements: [{ ...requirement, operations: [...requirement.operations, {
      ...requirement.operations[0], id: "write",
    }] }], bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: valid.id, version: "1.0.0", primitives: [reader], workerRoles: [] } }))
      .toThrow("shared_records_operation_unsupported");
  });
  it("limits shared ask-to-change declarations to exact provider action IDs", () => {
    const reader = { schemaVersion: "1.0", kind: "canvas", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: ["extension.gadget.read"], lifecycle: {},
      layout: "DualPane.DataGrid", component: "./catalog.tsx", dynamicPage: false,
      gadgetReads: [{ gadgetId: "products", from: "ext_store", tables: ["products"], askToChange: ["receivestock"],
        recordTypes: [{ typeId: "naelao.product@1", table: "products", fields: ["id", "name"] }] }] };
    const requirement = { id: "shared_products", kind: "shared_records", apiVersion: "1.0", scope: "project",
      binding: { from: "ext_store", gadgetId: "products", typeId: "naelao.product@1", table: "products", fields: ["id", "name"], actionIds: ["receivestock"] },
      operations: ["read", "ask_to_change.receivestock"].map(id => ({ id, input: { schemaVersion: "1.0", fields: {} }, output: { schemaVersion: "1.0", fields: {} },
        idempotency: id === "read" ? "none" : "required", meteringUnit: "request" })),
      limits: { requestsPerMinute: 60, maxConcurrent: 1, maxBytesPerOperation: 32768 } };
    const manifest = validateExtensionManifest({ ...valid, id: "ext_reader", capabilityRequirements: ["extension.gadget.read"], resourceRequirements: [requirement], bundle: {
      schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [reader], workerRoles: [],
    } });
    expect(findUnsupportedExtensionResources(manifest.resourceRequirements!)).toEqual([]);
    expect(manifest.resourceRequirements?.[0]?.binding).toMatchObject({ actionIds: ["receivestock"] });
    expect(() => validateExtensionManifest({ ...valid, id: "ext_reader", capabilityRequirements: ["extension.gadget.read"],
      resourceRequirements: [{ ...requirement, operations: requirement.operations.map(operation => operation.id.startsWith("ask_to_change.")
        ? { ...operation, id: "ask_to_change.adjuststock" } : operation) }], bundle: {
        schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [reader], workerRoles: [],
      } })).toThrow("shared_records_operation_unsupported");
  });
  it("binds structured data requests to existing project workflow Gadget grants", () => {
    const structured = {
      id: "records", kind: "structured_data", apiVersion: "1.0", scope: "project", binding: { gadgetId: "catalog", tables: ["records"] },
      operations: [{ id: "get", input: { schemaVersion: "1.0", fields: {
        table: { type: "string", required: true, maxLength: 63 }, id: { type: "string", required: true, maxLength: 256 },
      } }, output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } },
      idempotency: "none", meteringUnit: "request" }],
      limits: { requestsPerMinute: 30, maxConcurrent: 2, maxBytesPerOperation: 32768 },
    };
    const manifest = { ...valid, capabilityRequirements: ["extension.workflow"], resourceRequirements: [structured], bundle: {
      schemaVersion: "1.0", kind: "extension_bundle", id: valid.id, version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "gadget", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE records (id TEXT PRIMARY KEY, name TEXT NOT NULL)" },
        { schemaVersion: "1.0", kind: "workflow", id: "lookup", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./lookup.ts", steps: ["lookup"], toolNames: ["extension.gadget.get", "extension.resource.structured_data"] },
      ], workerRoles: [{ id: "lookup_role", principal: "project_member", invocation: "workflow_step", execution: "worker",
        entry: "./lookup.ts", primitiveIds: ["lookup"], gadgetActions: [{ gadgetId: "catalog", operations: ["extension.gadget.get"], tables: ["records"] }] }],
    } };
    const parsed = validateExtensionManifest(manifest);
    expect(parsed.resourceRequirements?.[0]?.binding).toEqual({ gadgetId: "catalog", tables: ["records"] });
    expect(resolveExtensionStructuredDataRequest({ manifest: parsed, workflowId: "lookup", requirementId: "records", operationId: "get",
      input: { table: "records", id: "record-1" } })).toMatchObject({ gadgetId: "catalog", gadgetOperation: "extension.gadget.get", table: "records",
      arguments: { table: "records", id: "record-1" } });
    expect(resolveExtensionStructuredDataRequest({ manifest: parsed, workflowId: "lookup", requirementId: "records", operationId: "get",
      input: { table: "private_records", id: "secret" } })).toBeNull();
    const boundedManifest = { ...parsed, resourceRequirements: parsed.resourceRequirements?.map(requirement => ({
      ...requirement, limits: { ...requirement.limits, maxBytesPerOperation: 50 },
    })) };
    expect(resolveExtensionStructuredDataRequest({ manifest: boundedManifest, workflowId: "lookup", requirementId: "records", operationId: "get",
      input: { table: "records", id: "x".repeat(40) } })).toBeNull();
    expect(() => validateExtensionManifest({ ...manifest, resourceRequirements: [{ ...structured, binding: { gadgetId: "catalog", tables: ["private_records"] } }] }))
      .toThrow("structured_data_binding_exceeds_installed_workflow_grant");
    expect(() => validateExtensionManifest({ ...manifest, resourceRequirements: [{ ...structured, binding: undefined }] }))
      .toThrow("structured_data_project_gadget_binding_required");
  });
  it("binds jobs to named signed workflows and rejects recursive or widened targets", () => {
    const manifest = validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], bundle: jobWorkflowBundle(),
      resourceRequirements: [jobsRequirement()] });
    expect(manifest.resourceRequirements?.[0]?.binding).toEqual({ workflowIds: ["process_job"] });
    expect(resolveExtensionJobResourceRequest({ manifest, workflowId: "request_jobs", requirementId: "background", operationId: "enqueue",
      input: { workflowId: "process_job", paramsJson: "{\"recordId\":\"item-1\"}", deadlineSeconds: 30 } }))
      .toMatchObject({ targetWorkflowId: "process_job", params: { recordId: "item-1" }, deadlineSeconds: 30 });
    expect(resolveExtensionJobResourceRequest({ manifest, workflowId: "request_jobs", requirementId: "background", operationId: "enqueue",
      input: { workflowId: "unlisted_workflow" } })).toBeNull();
    expect(resolveExtensionJobResourceRequest({ manifest, workflowId: "process_job", requirementId: "background", operationId: "enqueue",
      input: { workflowId: "process_job" } })).toBeNull();
    expect(resolveExtensionJobResourceRequest({ manifest, workflowId: "request_jobs", requirementId: "background", operationId: "enqueue",
      input: { workflowId: "process_job", paramsJson: "[]" } })).toBeNull();
    expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], bundle: jobWorkflowBundle(valid.id, true),
      resourceRequirements: [jobsRequirement()] })).toThrow("jobs_target_workflow_invalid_or_recursive");
    expect(() => validateExtensionManifest({ ...valid, resourceRequirements: [{ ...jobsRequirement(), scope: "installation" }] }))
      .toThrow("jobs_project_workflow_binding_required");
  });
  it("binds Knowledge search to an owner publication named by a signed Project workflow", () => {
    const requirement = { id: "knowledge_search", kind: "knowledge", apiVersion: "1.0", scope: "project", binding: { publicationIds: ["owner_docs"] },
      operations: [{ id: "search", input: { schemaVersion: "1.0", fields: {
        publicationId: { type: "string", required: true, maxLength: 64 }, query: { type: "string", required: true, maxLength: 1000 },
        topK: { type: "number", minimum: 1, maximum: 3 },
      } }, output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } },
      idempotency: "none", meteringUnit: "request" }], limits: { requestsPerMinute: 10, maxConcurrent: 1, maxBytesPerOperation: 4096 } };
    const bundle = { schemaVersion: "1.0", kind: "extension_bundle", id: valid.id, version: "1.0.0", primitives: [
      { schemaVersion: "1.0", kind: "workflow", id: "lookup", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
        executionMode: "headless", entry: "./lookup.ts", steps: ["lookup"], toolNames: ["extension.resource.knowledge"] },
    ], workerRoles: [{ id: "lookup_role", principal: "project_member", invocation: "workflow_step", execution: "worker",
      entry: "./lookup.ts", primitiveIds: ["lookup"] }] };
    const manifest = validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], resourceRequirements: [requirement], bundle });
    expect(manifest.resourceRequirements?.[0]?.binding).toEqual({ publicationIds: ["owner_docs"] });
    expect(findUnsupportedExtensionResources(manifest.resourceRequirements!)).toEqual([{ requirementId: "knowledge_search", kind: "knowledge", operations: ["search"] }]);
    expect(resolveExtensionKnowledgeResourceRequest({ manifest, workflowId: "lookup", requirementId: "knowledge_search", operationId: "search",
      input: { publicationId: "owner_docs", query: "  current policy  ", topK: 2 } })).toMatchObject({ publicationId: "owner_docs", query: "current policy", topK: 2 });
    expect(resolveExtensionKnowledgeResourceRequest({ manifest, workflowId: "lookup", requirementId: "knowledge_search", operationId: "search",
      input: { publicationId: "other_docs", query: "current policy" } })).toBeNull();
    expect(resolveExtensionKnowledgeResourceRequest({ manifest, workflowId: "lookup", requirementId: "knowledge_search", operationId: "search",
      input: { publicationId: "owner_docs", query: "x", topK: 4 } })).toBeNull();
    expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], resourceRequirements: [requirement], bundle: {
      ...bundle, primitives: [{ ...bundle.primitives[0], toolNames: [] }],
    } })).toThrow("knowledge_resource_workflow_role_required");
  });
  it("parses versioned resource requirements without treating them as grants", async () => {
    const requirement = { id: "catalog", kind: "objects", apiVersion: "1.0", scope: "project", operations: [
      { id: "put", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 },
        dataBase64: { type: "string", required: true, maxLength: 1024 }, contentType: { type: "string", required: true, maxLength: 128 } } },
        output: { schemaVersion: "1.0", fields: { stored: { type: "boolean", required: true }, size: { type: "number", required: true, minimum: 0, maximum: 65536 },
          sha256: { type: "string", required: true, maxLength: 64 } } }, idempotency: "required", meteringUnit: "byte" },
    ], limits: { requestsPerMinute: 40, maxConcurrent: 3, maxBytesPerOperation: 1024 } };
    const parsed = validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], resourceRequirements: [requirement], bundle: objectWorkflowBundle() });
    expect(parsed.resourceRequirements?.[0]).toMatchObject({ id: "catalog", apiVersion: "1.0", kind: "objects", scope: "project" });
    expect(findUnsupportedExtensionResources(parsed.resourceRequirements!)).toEqual([{ requirementId: "catalog", kind: "objects", operations: ["put"] }]);
    const scope = { tenantId: "tenant_a", spaceId: "space_a", projectId: "project_a", installationId: "install_a", principalId: "user_a" };
    const harness = createLocalExtensionResourceHarness(parsed.resourceRequirements!, scope,
      async () => ({ stored: true, size: 1, sha256: "a".repeat(64) }), () => Date.parse("2029-01-01T00:00:00.000Z"));
    expect(harness.mode).toBe("simulated");
    await expect(harness.client.execute("catalog", "put", { key: "sample", dataBase64: "eA==", contentType: "text/plain" }, "request-0001"))
      .resolves.toEqual({ stored: true, size: 1, sha256: "a".repeat(64) });
    expect(() => validateExtensionManifest({ ...valid, resourceRequirements: [{ ...requirement, version: "latest" }] })).toThrow("invalid_resource_requirement_field");
    expect(() => validateExtensionManifest({ ...valid, resourceRequirements: [{ ...requirement, operations: [{ ...requirement.operations[0], idempotency: "optional" }] }] }))
      .toThrow("invalid_resource_idempotency");
  });
  it("scopes resource calls to an active host grant, validates input and requires idempotency", async () => {
    const requirement = validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], bundle: objectWorkflowBundle(), resourceRequirements: [{ id: "catalog", kind: "objects", apiVersion: "1.0", scope: "project",
      operations: [{ id: "put", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 },
        dataBase64: { type: "string", required: true, maxLength: 1024 }, contentType: { type: "string", required: true, maxLength: 128 } } },
        output: { schemaVersion: "1.0", fields: { stored: { type: "boolean", required: true }, size: { type: "number", required: true, minimum: 0, maximum: 65536 },
          sha256: { type: "string", required: true, maxLength: 64 } } }, idempotency: "required", meteringUnit: "byte" }],
      limits: { requestsPerMinute: 40, maxConcurrent: 3, maxBytesPerOperation: 1024 } }] }).resourceRequirements!;
    const scope = { tenantId: "tenant_a", spaceId: "space_a", projectId: "project_a", installationId: "install_a", principalId: "user_a" };
    const grant = { handle: "host:opaque", requirementId: "catalog", kind: "objects" as const, apiVersion: "1.0" as const, scope,
      operations: ["put"], status: "active" as const, expiresAt: "2030-01-01T00:00:00.000Z" };
    const calls: unknown[] = [];
    const value = { key: "sample", dataBase64: "eA==", contentType: "text/plain" };
    const output = { stored: true, size: 1, sha256: "a".repeat(64) };
    const client = createExtensionResourceClient(requirement, [grant], scope, { async execute(request) { calls.push(request); return output; } }, () => Date.parse("2029-01-01T00:00:00.000Z"));
    await expect(client.execute("catalog", "put", value)).rejects.toThrow("resource_idempotency_key_required");
    await expect(client.execute("catalog", "put", { ...value, providerBucket: "other-tenant" }, "request-0001"))
      .rejects.toThrow("resource_input_unknown_field:providerBucket");
    await expect(client.execute("catalog", "put", value, "request-0001")).resolves.toEqual(output);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ handle: "host:opaque", scope, idempotencyKey: "request-0001" });
    const mismatched = createExtensionResourceClient(requirement, [{ ...grant, scope: { ...scope, installationId: "install_b" } }], scope,
      { async execute(request) { calls.push(request); return output; } }, () => Date.parse("2029-01-01T00:00:00.000Z"));
    await expect(mismatched.execute("catalog", "put", value, "request-0002")).rejects.toThrow("resource_grant_scope_mismatch");
    expect(calls).toHaveLength(1);
  });
  it("applies declared byte and request quotas in the SDK adapter contract", async () => {
    const requirement = validateExtensionManifest({ ...valid, capabilityRequirements: ["extension.workflow"], bundle: jobWorkflowBundle(),
      resourceRequirements: [jobsRequirement(128)] }).resourceRequirements!;
    const scope = { tenantId: "tenant_a", spaceId: "space_a", projectId: "project_a", installationId: "install_a", principalId: "user_a" };
    const grant = { handle: "host:opaque", requirementId: "background", kind: "jobs" as const, apiVersion: "1.0" as const, scope,
      operations: ["enqueue"], status: "active" as const, expiresAt: "2030-01-01T00:00:00.000Z" };
    let finish: ((value: { jobId: string; status: string }) => void) | undefined, firstCall = true;
    const operationClient = createExtensionResourceClient(requirement, [grant], scope,
      { execute: () => firstCall ? (firstCall = false, new Promise(resolve => { finish = resolve; })) : Promise.resolve({ jobId: "job_b", status: "queued" }) },
      () => Date.parse("2029-01-01T00:00:00.000Z"));
    await expect(operationClient.execute("background", "enqueue", { workflowId: "process_job", paramsJson: "x".repeat(110) }, "request-0001"))
      .rejects.toThrow("resource_operation_size_exceeded");
    const first = operationClient.execute("background", "enqueue", { workflowId: "process_job", paramsJson: "{}" }, "request-0001");
    await expect(operationClient.execute("background", "enqueue", { workflowId: "process_job" }, "request-0002"))
      .rejects.toThrow("resource_concurrency_limit_exceeded");
    finish?.({ jobId: "job_a", status: "queued" });
    await expect(first).resolves.toMatchObject({ jobId: "job_a", status: "queued" });
    await expect(operationClient.execute("background", "enqueue", { workflowId: "process_job" }, "request-0002"))
      .resolves.toMatchObject({ jobId: "job_b", status: "queued" });
    await expect(operationClient.execute("background", "enqueue", { workflowId: "process_job" }, "request-0003"))
      .rejects.toThrow("resource_rate_limit_exceeded");
  });
  it("validates and canonicalizes exact dependency pins", () => {
    const manifest = validateExtensionManifest({ ...valid, dependencies: [
      { extensionId: "ext_zeta", version: "2.1.0", manifestSha256: "b".repeat(64) },
      { extensionId: "ext_alpha", version: "1.0.0-rc.1", manifestSha256: "a".repeat(64) },
    ] });
    expect(manifest.dependencies?.map(item => item.extensionId)).toEqual(["ext_alpha", "ext_zeta"]);
    expect(() => validateExtensionManifest({ ...valid, dependencies: [{ extensionId: "ext_safe", version: "1.0.0", manifestSha256: "a".repeat(64) }] }))
      .toThrow("duplicate_or_self_dependency");
    expect(() => validateExtensionManifest({ ...valid, dependencies: [
      { extensionId: "ext_alpha", version: "1.0.0", manifestSha256: "a".repeat(64) },
      { extensionId: "ext_alpha", version: "2.0.0", manifestSha256: "b".repeat(64) },
    ] })).toThrow("duplicate_or_self_dependency");
    expect(() => validateExtensionManifest({ ...valid, dependencies: [{ extensionId: "ext_alpha", version: "latest", manifestSha256: "a".repeat(64) }] }))
      .toThrow("invalid_dependency_version");
    expect(() => validateExtensionManifest({ ...valid, dependencies: [{ extensionId: "ext_alpha", version: "1.0.0", manifestSha256: "invalid" }] }))
      .toThrow("invalid_dependency_manifest_digest");
  });
  it("resolves exact same-scope dependency closure and rejects missing pins, cycles, and transitive conflicts", async () => {
    const released = (id: string, version: string, dependencies: unknown[] = []) => validateExtensionManifest({
      id, type: "extension", declaredPermissions: ["repo.read"], capabilityRequirements: ["repo.read"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id, version, primitives: [] }, dependencies,
    });
    const leafV1 = released("ext_leaf", "1.0.0"), leafV2 = released("ext_leaf", "2.0.0");
    const leafV1Digest = await digestExtensionManifest(leafV1), leafV2Digest = await digestExtensionManifest(leafV2);
    const middle = released("ext_middle", "1.0.0", [{ extensionId: "ext_leaf", version: "1.0.0", manifestSha256: leafV1Digest }]);
    const middleDigest = await digestExtensionManifest(middle);
    const root = released("ext_root", "1.0.0", [{ extensionId: "ext_middle", version: "1.0.0", manifestSha256: middleDigest }]);
    const installed = [
      { extensionId: "ext_middle", releaseVersion: "1.0.0", manifestSha256: middleDigest, manifest: middle },
      { extensionId: "ext_leaf", releaseVersion: "1.0.0", manifestSha256: leafV1Digest, manifest: leafV1 },
    ];
    await expect(resolveExtensionDependencyClosure(root, installed)).resolves.toMatchObject({ resolved: true,
      dependencies: [{ extensionId: "ext_leaf", version: "1.0.0" }, { extensionId: "ext_middle", version: "1.0.0" }] });
    await expect(resolveExtensionDependencyClosure(root, installed.slice(0, 1))).resolves.toMatchObject({ resolved: false, error: "dependency_unresolved" });
    const cycleB = released("ext_cycle_b", "1.0.0", [{ extensionId: "ext_cycle_a", version: "1.0.0", manifestSha256: "c".repeat(64) }]);
    const cycleRoot = released("ext_cycle_a", "1.0.0", [{ extensionId: "ext_cycle_b", version: "1.0.0", manifestSha256: await digestExtensionManifest(cycleB) }]);
    await expect(resolveExtensionDependencyClosure(cycleRoot, [{ extensionId: "ext_cycle_b", releaseVersion: "1.0.0",
      manifestSha256: await digestExtensionManifest(cycleB), manifest: cycleB }])).resolves.toMatchObject({ resolved: false, error: "dependency_cycle" });
    const otherMiddle = released("ext_other_middle", "1.0.0", [{ extensionId: "ext_leaf", version: "2.0.0", manifestSha256: leafV2Digest }]);
    const conflictRoot = released("ext_conflict_root", "1.0.0", [
      { extensionId: "ext_leaf", version: "1.0.0", manifestSha256: leafV1Digest },
      { extensionId: "ext_other_middle", version: "1.0.0", manifestSha256: await digestExtensionManifest(otherMiddle) },
    ]);
    await expect(resolveExtensionDependencyClosure(conflictRoot, [
      { extensionId: "ext_leaf", releaseVersion: "1.0.0", manifestSha256: leafV1Digest, manifest: leafV1 },
      { extensionId: "ext_leaf", releaseVersion: "2.0.0", manifestSha256: leafV2Digest, manifest: leafV2 },
      { extensionId: "ext_other_middle", releaseVersion: "1.0.0", manifestSha256: await digestExtensionManifest(otherMiddle), manifest: otherMiddle },
    ])).resolves.toMatchObject({ resolved: false, error: "dependency_pin_conflict" });
  });
  it("accepts bounded branch-isolated container parallelism and rejects unsupported claims", () => {
    const container = { schemaVersion: "1.0", kind: "container", id: "media_runtime", version: "1.0.0",
      permissions: [{ scope: "PROJECT_BOUND", actions: ["execute"], resource: "container" }], capabilityRequirements: ["native-execution"], lifecycle: {},
      image: "registry.example/media@sha256:" + "a".repeat(64), resources: { memoryMb: 1024, cpuCores: 1, timeoutSeconds: 30 }, exportedBinaries: ["ffmpeg"],
      parallelExecution: { isolation: "worker_branch", maxConcurrentWorkers: 3 } };
    expect(parseExtensionPrimitive(container)).toMatchObject({ parallelExecution: { isolation: "worker_branch", maxConcurrentWorkers: 3 } });
    expect(() => parseExtensionPrimitive({ ...container, parallelExecution: { isolation: "shared_workspace", maxConcurrentWorkers: 3 } })).toThrow("container_parallel_isolation_unsupported");
    expect(() => parseExtensionPrimitive({ ...container, parallelExecution: { isolation: "worker_branch", maxConcurrentWorkers: 9 } })).toThrow("container_parallel_limit_exceeded");
  });
  it("requires explicit read and write capabilities for shared-drive grants", () => {
    const grant = { path: "/space/shared/dropzones/audio/", access: "READ_WRITE" };
    expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: ["space.shared.read"], shared_filesystem: [grant] }))
      .toThrow("shared_filesystem_write_capability_required");
    const manifest = validateExtensionManifest({ ...valid, capabilityRequirements: ["space.shared.read", "space.shared.write"], shared_filesystem: [grant] });
    expect(manifest.shared_filesystem).toEqual([grant]);
    expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: ["space.shared.read"], shared_filesystem: [{ path: "/space/shared/dropzones/audio/", access: "READ" }] }))
      .not.toThrow();
  });
  it.each(["/space/shared/../assistant/", "/space/shared//audio/", "/space/shared/audio", "/space/private/"])("rejects noncanonical or out-of-root shared grants: %s", path => {
    expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: ["space.shared.read"], shared_filesystem: [{ path, access: "READ" }] }))
      .toThrow("invalid_shared_filesystem_path");
  });
  it("jails shared-drive paths to the granted directory and access mode", () => {
    const grants = [{ path: "/space/shared/dropzones/audio/", access: "READ" as const }];
    expect(isSharedFilesystemPathAllowed(grants, "dropzones/audio/in.wav", "read")).toBe(true);
    expect(isSharedFilesystemPathAllowed(grants, "dropzones/audio/in.wav", "write")).toBe(false);
    expect(isSharedFilesystemPathAllowed(grants, "dropzones/audio-old/in.wav", "read")).toBe(false);
    expect(isSharedFilesystemPathAllowed(grants, "dropzones/audio/../../assistant/memory.sqlite", "read")).toBe(false);
    expect(isSharedFilesystemPathAllowed(grants, "/space/shared/dropzones/audio/in.wav", "read")).toBe(false);
  });
  it("verifies declared requirements against Gatekeeper capabilities", () => expect(validateExtensionManifest(valid, { gatekeeperCapabilities: ["repo.read"] }).id).toBe("ext_safe"));
  it("validates modular releaseVersion without treating it as the legacy version field", () => {
    expect(validateExtensionManifest({ ...valid, releaseVersion: "1.2.3" }).releaseVersion).toBe("1.2.3");
    expect(() => validateExtensionManifest({ ...valid, releaseVersion: "latest" })).toThrow("invalid_release_version");
  });
  it("fails closed without explicit requirements", () => expect(() => validateExtensionManifest({ ...valid, capabilityRequirements: [] })).toThrow("capability_requirements_required"));
  it("rejects missing Gatekeeper grants", () => expect(() => validateExtensionManifest(valid, { gatekeeperCapabilities: [] })).toThrow("gatekeeper_capability_denied"));
  it("validates signed, per-installation settings schemas and normalized values", () => {
    const schema = { schemaVersion: 1, fields: [
      { id: "language", type: "select", label: "Language", options: [{ value: "en", label: "English" }, { value: "fr", label: "French" }], defaultValue: "en" },
      { id: "greeting", type: "text", label: "Greeting", required: true, minLength: 2, maxLength: 80 },
    ] } as const;
    const manifest = validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"],
      capabilityRequirements: ["repo.read", "extension.settings.read"], settingsSchema: schema });
    expect(manifest.settingsSchema).toEqual(schema);
    expect(validateExtensionSettingsValues(manifest, { greeting: "Hello" })).toEqual({ language: "en", greeting: "Hello" });
    expect(validateExtensionSettingsValues(manifest, {}, { allowIncomplete: true })).toEqual({ language: "en" });
    expect(() => validateExtensionSettingsValues(manifest, { greeting: "" })).toThrow("Required setup value missing");
    expect(() => validateExtensionSettingsValues(manifest, { greeting: "Hello", extra: true })).toThrow("Unknown setup field");
    expect(() => validateExtensionManifest({ ...valid, settingsSchema: schema })).toThrow("settings_read_capability_required");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"], capabilityRequirements: ["repo.read", "extension.settings.read"],
      settingsSchema: { schemaVersion: 3, fields: [] } })).toThrow("unsupported_settings_schema_version");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"], capabilityRequirements: ["repo.read", "extension.settings.read"],
      settingsSchema: { schemaVersion: 1, fields: [{ id: "api_key", type: "text", label: "Provider access" }] } })).toThrow("cannot request provider credentials");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"],
      capabilityRequirements: ["repo.read", "extension.settings.read", "extension.settings.configure"], settingsSchema: schema })).toThrow("settings_configure_permission_required");
  });
  it("accepts only the explicit owner-publish settings activation policy", () => {
    const schema = { schemaVersion: 1, fields: [{ id: "greeting", type: "text", label: "Greeting", defaultValue: "Hello" }] } as const;
    const permissions = ["repo.read", "extension.settings.read", "extension.settings.configure"];
    const capabilities = ["repo.read", "extension.settings.read", "extension.settings.configure"];
    expect(validateExtensionManifest({ ...valid, declaredPermissions: permissions, capabilityRequirements: capabilities,
      settingsSchema: schema, settingsActivation: "owner_publish" }).settingsActivation).toBe("owner_publish");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: permissions, capabilityRequirements: capabilities,
      settingsActivation: "owner_publish" })).toThrow("settings_activation_schema_required");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: permissions, capabilityRequirements: capabilities,
      settingsSchema: schema, settingsActivation: "automatic" })).toThrow("invalid_settings_activation");
  });
  it("reuses versioned Template conditions and localization in per-installation settings", () => {
    const manifest = validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"],
      capabilityRequirements: ["repo.read", "extension.settings.read"], settingsSchema: { schemaVersion: 2, fields: [
        { id: "enabled", type: "boolean", label: "Enabled", defaultValue: false },
        { id: "greeting", type: "text", label: "Greeting", required: true, minLength: 2, maxLength: 80,
          visibleWhen: { fieldId: "enabled", equals: true }, localization: { label: { en: "Greeting", fr: "Salutation" } } },
      ] } });
    expect(manifest.settingsSchema?.schemaVersion).toBe(2);
    expect(validateExtensionSettingsValues(manifest, { enabled: true, greeting: "Hello" })).toEqual({ enabled: true, greeting: "Hello" });
    expect(validateExtensionSettingsValues(manifest, { enabled: false, greeting: "Ignored" })).toEqual({ enabled: false });
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "extension.settings.read"],
      capabilityRequirements: ["repo.read", "extension.settings.read"], settingsSchema: { schemaVersion: 2, fields: [
        { id: "greeting", type: "text", label: "Greeting", visibleWhen: { fieldId: "missing", equals: true } },
      ] } })).toThrow("visibility must reference an earlier field");
  });
  it("requires read and configure grants for the Template setup runtime API", () => {
    const readOnly = validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "template.setup.read"],
      capabilityRequirements: ["repo.read", "template.setup.read"] });
    expect(readOnly.capabilityRequirements).toContain("template.setup.read");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "template.setup.configure"],
      capabilityRequirements: ["repo.read", "template.setup.configure"] })).toThrow("template_setup_read_capability_required");
    expect(() => validateExtensionManifest({ ...valid, declaredPermissions: ["repo.read", "template.setup.read"],
      capabilityRequirements: ["repo.read", "template.setup.read", "template.setup.configure"] })).toThrow("template_setup_configure_permission_required");
  });
  it.each([{ systemPromptLayers: ["replace"] }, { replLoopStepBounds: 999 }, { bypassWriteGuard: true }, { unsandboxedTools: ["bash"] }])("rejects kernel mutation %#", attack => expect(() => validateExtensionManifest({ ...valid, ...attack })).toThrow("invalid_extension_manifest"));
  it("accepts all four ownership scopes while preserving legacy names", () => {
    const scopes = ["PROJECT_SHARED", "PROJECT_USER", "SPACE_SHARED", "SPACE_USER"] as const;
    const tiers = [2, 1, 3, 1] as const;
    for (const [index, scope] of scopes.entries()) {
      const manifest = { ...valid, gadgets: [{ id: `gadget_${index}`, name: "Scoped", viewportComponent: "./view.ts", scope, gadgetTier: tiers[index], defaultSchemaSql: "CREATE TABLE records(id TEXT)" }] };
      expect(validateExtensionManifest(manifest).gadgets[0]?.scope).toBe(scope);
    }
  });
  it("accepts ordered forward-only schema migrations and rejects executable or unordered definitions", () => {
    const manifest = { ...valid, gadgets: [{ id: "notes", name: "Notes", viewportComponent: "./view.ts", scope: "PROJECT_SHARED", gadgetTier: 2, defaultSchemaSql: "CREATE TABLE notes(id TEXT)", migrations: [
      { version: 1, description: "add note state", up: "ALTER TABLE notes ADD COLUMN state TEXT NOT NULL DEFAULT 'draft';" },
      { version: 2, description: "index state", up: "CREATE INDEX notes_state ON notes(state);" },
    ] }] };
    expect(validateExtensionManifest(manifest).gadgets[0]?.migrations).toHaveLength(2);
    expect(() => validateExtensionManifest({ ...manifest, gadgets: [{ ...manifest.gadgets[0], migrations: [{ version: 2, description: "second", up: "CREATE TABLE x(id TEXT)" }, { version: 1, description: "first", up: "CREATE TABLE y(id TEXT)" }] }] })).toThrow("migration_versions_must_increase");
  });
  it("rejects traversal in legacy script and viewport paths", () => {
    expect(() => validateExtensionManifest({ ...valid, gadgets: [{ id: "gadget_a", name: "A", viewportComponent: "./../escape.ts", scope: "PROJECT_SHARED", gadgetTier: 2, defaultSchemaSql: "" }] }))
      .toThrow("invalid_extension_manifest:invalid_viewport");
    expect(() => validateExtensionManifest({ ...valid, daemons: [{ id: "daemon_a", name: "A", workflowScript: "./../../escape.ts", memoryScope: "PROJECT_BOUND" }] }))
      .toThrow("invalid_extension_manifest:invalid_workflow_script");
    expect(() => validateExtensionManifest({ ...valid, commands: [{ name: "command_a", scriptPath: "../escape.ts" }] }))
      .toThrow("invalid_extension_manifest:invalid_command_path");
  });
  it("bounds recursive manifest inspection and repeated references", () => {
    const deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let index = 0; index < 70; index++) { cursor.next = {}; cursor = cursor.next as Record<string, unknown>; }
    expect(() => validateExtensionManifest({ ...valid, metadata: deep })).toThrow("invalid_extension_manifest:manifest_complexity_limit");
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => validateExtensionManifest({ ...valid, metadata: cycle })).toThrow("invalid_extension_manifest:manifest_cycle");
    expect(() => validateExtensionManifest({ ...valid, gadgets: Array.from({ length: 129 }, () => ({})) })).toThrow("invalid_extension_manifest:arrays_required_or_limit_exceeded");
  });
});

describe("composed extension bundle contract", () => {
  const bundle = {
    schemaVersion: "1.0", kind: "extension_bundle", id: "ext_trading_mentor", version: "1.0.0",
    primitives: [
      { schemaVersion: "1.0", kind: "canvas", id: "mentor_console", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./console.tsx", dynamicPage: false },
      { schemaVersion: "1.0", kind: "channel", id: "student_whatsapp", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "whatsapp", connectionId: "student_channel", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"], knowledgeCollections: ["course_material"], session: { enabled: true, maxBytes: 2048, ttlDays: 30 } },
    ],
    workerRoles: [{ id: "answer_student", principal: "external_channel_subject", invocation: "workflow_step", execution: "worker", entry: "./answer.ts", primitiveIds: ["student_whatsapp"] }],
    connections: [{ id: "student_channel", provider: "whatsapp", purpose: "Receive and reply to student messages", required: true }],
    knowledge: [{ id: "course_material", purpose: "Answer student questions from owner-approved materials", access: "owner_published_external" }],
  } as const;

  it("composes UI, public channel, execution role, host connection, and explicit knowledge publication", () => {
    expect(parseExtensionBundle(bundle)).toMatchObject({ id: "ext_trading_mentor", primitives: [{ kind: "canvas" }, { kind: "channel" }], workerRoles: [{ execution: "worker" }], knowledge: [{ access: "owner_published_external" }] });
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], session: { enabled: true, maxBytes: 8192 } }] })).toThrow("invalid_channel_session_max_bytes");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], session: { enabled: false } }] })).toThrow("channel_session_must_be_opt_in");
    expect(parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_text", maxFiles: 3, maxTotalBytes: 2 * 1024 * 1024 } }] }).primitives[1])
      .toMatchObject({ attachmentAccess: { mode: "read_text", maxFiles: 3 } });
    expect(parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_image", maxFiles: 1, maxTotalBytes: 480 * 1024 } }] }).primitives[1])
      .toMatchObject({ attachmentAccess: { mode: "read_image", maxFiles: 1, maxTotalBytes: 480 * 1024 } });
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_binary" } }] })).toThrow("invalid_channel_attachment_mode");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_text", maxFiles: 4 } }] })).toThrow("invalid_channel_attachment_max_files");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_image", maxFiles: 2 } }] })).toThrow("invalid_channel_image_max_files");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], attachmentAccess: { mode: "read_image", maxTotalBytes: 480 * 1024 + 1 } }] })).toThrow("invalid_channel_image_max_bytes");
  });
  it("keeps invocation role and execution tier distinct and rejects dangling references", () => {
    expect(() => parseExtensionBundle({ ...bundle, workerRoles: [{ ...bundle.workerRoles[0], primitiveIds: ["missing"] }] })).toThrow("invalid_worker_primitive_reference");
    expect(() => parseExtensionBundle({ ...bundle, workerRoles: [{ ...bundle.workerRoles[0], execution: "subagent" }] })).toThrow("invalid_worker_execution");
  });
  it("rejects connection secrets and implicit Knowledge exposure from the package", () => {
    expect(() => parseExtensionBundle({ ...bundle, connections: [{ ...bundle.connections[0], accessToken: "secret" }] })).toThrow("unknown_field:accessToken");
    expect(() => parseExtensionBundle({ ...bundle, knowledge: [{ ...bundle.knowledge[0], access: "project_all" }] })).toThrow("invalid_knowledge_access");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [bundle.primitives[0], { ...bundle.primitives[1], knowledgeCollections: ["all_project_files"] }] })).toThrow("invalid_channel_knowledge_collections");
    expect(() => parseExtensionBundle({ ...bundle, knowledge: [] })).toThrow("invalid_channel_knowledge_reference");
    expect(() => parseExtensionBundle({ ...bundle, knowledge: [{ ...bundle.knowledge[0], access: "member_only" }] })).toThrow("channel_knowledge_must_be_explicitly_published");
    expect(() => parseExtensionBundle({ ...bundle, connections: [{ ...bundle.connections[0], provider: "telegram" }] })).toThrow("invalid_channel_connection_provider_reference");
  });
  it("consumes a versioned bundle at the installation trust boundary and derives runtime channel declarations", () => {
    const manifest = validateExtensionManifest({ ...valid, id: "ext_trading_mentor", capabilityRequirements: ["channel.invoke"], bundle });
    expect(manifest.bundle?.version).toBe("1.0.0");
    expect(manifest.channels).toEqual([bundle.primitives[1]]);
    expect(() => validateExtensionManifest({ ...valid, id: "ext_trading_mentor", capabilityRequirements: ["channel.invoke"], bundle, channels: [] }))
      .toThrow("bundle_channel_declaration_mismatch");
    expect(() => validateExtensionManifest({ ...valid, bundle })).toThrow("bundle_extension_id_mismatch");
  });
  it("rejects path traversal in composed asset, lifecycle, and worker entry paths", () => {
    expect(() => parseExtensionBundle({ ...bundle, primitives: [{ ...bundle.primitives[0], component: "./../outside.tsx" }, bundle.primitives[1]] }))
      .toThrow("invalid_extension_contract:invalid_canvas_component");
    expect(() => parseExtensionBundle({ ...bundle, primitives: [{ ...bundle.primitives[0], lifecycle: { onLoad: "./../outside.ts" } }, bundle.primitives[1]] }))
      .toThrow("invalid_extension_contract:invalid_lifecycle_hook");
    expect(() => parseExtensionBundle({ ...bundle, workerRoles: [{ ...bundle.workerRoles[0], entry: "../../outside.ts" }] }))
      .toThrow("invalid_extension_contract:invalid_worker_entry");
  });
  it("validates the published trading mentor channel starter package", () => {
    const manifest = JSON.parse(readFileSync(new URL("../examples/trading-mentor-channel/manifest.json", import.meta.url), "utf8"));
    expect(manifest.id).toBe("ext_trading_mentor_student_helper");
    expect(() => parseExtensionBundle(manifest.bundle)).not.toThrow();
    expect(() => validateExtensionManifest(manifest, { gatekeeperCapabilities: manifest.capabilityRequirements })).not.toThrow();
    expect(manifest.bundle.primitives.map((part: { id: string }) => part.id)).toEqual(["mentor_console", "trade_journal", "student_whatsapp", "place_order"]);
    expect(manifest.bundle.workerRoles[0].primitiveIds).toEqual(["place_order"]);
  });
  it("binds an executable workflow part to an explicit worker role and entry artifact", () => {
    const workflow = { schemaVersion: "1.0", kind: "workflow", id: "place_order", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      executionMode: "interactive", entry: "./place-order.ts", steps: [], toolNames: ["orders.place", "orders.status"] };
    const composed = { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_trading_mentor", version: "1.0.0", primitives: [workflow],
      workerRoles: [{ id: "order_worker", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./place-order.ts", primitiveIds: ["place_order"] }] };
    expect(parseExtensionBundle(composed).primitives[0]).toMatchObject({ kind: "workflow", entry: "./place-order.ts", toolNames: ["orders.place", "orders.status"] });
    expect(() => parseExtensionBundle({ ...composed, workerRoles: [] })).toThrow("workflow_worker_role_binding_required");
    expect(() => parseExtensionBundle({ ...composed, workerRoles: [{ ...composed.workerRoles[0], principal: "public" }] })).toThrow("invalid_worker_principal");
    expect(() => parseExtensionBundle({ ...composed, primitives: [{ ...workflow, entry: "../outside.ts" }] })).toThrow("invalid_workflow");
    const gadget = { schemaVersion: "1.0", kind: "gadget", id: "journal", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE trades(id TEXT PRIMARY KEY)" };
    const withGadget = { ...composed, primitives: [gadget, { ...workflow, toolNames: ["extension.gadget.insert"] }],
      workerRoles: [{ ...composed.workerRoles[0], gadgetActions: [{ gadgetId: "journal", operations: ["extension.gadget.insert"], tables: ["trades"] }] }] };
    expect(parseExtensionBundle(withGadget).primitives).toHaveLength(2);
    expect(() => parseExtensionBundle({ ...composed, primitives: [{ ...workflow, toolNames: ["extension.gadget.insert"] }] })).toThrow("invalid_workflow_gadget_capability");
    expect(() => parseExtensionBundle({ ...withGadget, primitives: [gadget, { ...workflow, toolNames: ["extension.gadget.drop"] }] })).toThrow("invalid_workflow_gadget_capability");
    expect(() => parseExtensionBundle({ ...composed, primitives: [gadget, { ...workflow, toolNames: ["extension.gadget.insert"] }] })).toThrow("workflow_gadget_action_grant_required");
    expect(() => parseExtensionBundle({ ...withGadget, workerRoles: [{ ...withGadget.workerRoles[0], gadgetActions: [{ gadgetId: "journal", operations: ["extension.gadget.delete"], tables: ["trades"] }] }] })).toThrow("worker_gadget_operation_not_declared");
    expect(() => parseExtensionBundle({ ...withGadget, workerRoles: [{ ...withGadget.workerRoles[0], gadgetActions: [{ gadgetId: "journal", operations: ["extension.gadget.insert"], tables: ["private_notes"] }] }] })).toThrow("worker_gadget_table_not_declared");
    expect(() => parseExtensionBundle({ ...withGadget, workerRoles: [withGadget.workerRoles[0], { ...withGadget.workerRoles[0], id: "duplicate_order_role" }] })).toThrow("workflow_gadget_role_ambiguous");
  });
});
