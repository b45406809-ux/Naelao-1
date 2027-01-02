import { describe, expect, it } from "vitest";
import { SpaceDO } from "./SpaceDO.js";
import { createDOStorage as shimStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { mintInternalToken } from "@naelao/http";
import { signHmac } from "@naelao/crypto";
import { digestExtensionManifest, PERSONAL_ASSISTANT_SPACE_TEMPLATE, RECEIVE_STOCK_INPUT_SCHEMA, RECEIVE_STOCK_OUTPUT_SCHEMA, validateExtensionManifest } from "@naelao/agent-sdk";
import { spaceSharedDependencyExpansion } from "../extension-update-contract.js";
import { projectBoundExtensionUpdateClaims } from "../project-extension-update-review.js";

/** As on Cloudflare, where `rowsWritten` also counts index writes: one changed installation row reports several.
 * Without this the shim hid that every install, pause and removal was answered as a failure on staging. */
function createDOStorage() {
  const storage = shimStorage(), exec = storage.sql.exec.bind(storage.sql);
  storage.sql.exec = ((query: string, ...params: unknown[]) => {
    const result = exec(query, ...params);
    return /^\s*UPDATE extension_instances\b/i.test(query) && result.rowsWritten ? { ...result, rowsWritten: result.rowsWritten + 3 } : result;
  }) as typeof storage.sql.exec;
  return storage;
}

const planDb = { prepare: () => ({ bind: () => ({ first: async () => ({ plan_tier: "free" }) }) }) };

const image = "registry.example/media@sha256:" + "a".repeat(64);
function manifest(binary = "ffmpeg") {
  return { id: "ext_runtime_ffmpeg", type: "extension", declaredPermissions: ["container:execute"], capabilityRequirements: ["native-execution"],
    gadgets: [], daemons: [], commands: [], containers: [{ schemaVersion: "1.0", kind: "container", id: "ffmpeg", version: "1.0.0",
      permissions: [{ scope: "PROJECT_BOUND", actions: ["execute"], resource: "workspace" }], capabilityRequirements: ["native-execution"], lifecycle: {},
      image, resources: { memoryMb: 4096, cpuCores: 0.5, timeoutSeconds: 60 }, exportedBinaries: [binary], networkPolicy: "none" }] };
}

describe("runtime extension installation", () => {
  it("pins a shared-record approval to one provider installation and audit revision", async () => {
    const storage = createDOStorage(), secret = "shared-record-grant-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const recordType = { typeId: "naelao.product@1", table: "inventory", fields: ["id", "quantity", "version"] };
    const action = { schemaVersion: 1, id: "receivestock", name: "Receive stock", description: "Record a stock delivery.",
      operation: "inventory.receiveStock.v1", installationScope: "PROJECT_BOUND", dataScope: "PROJECT_BOUND", table: "inventory", idColumn: "id",
      quantityColumn: "quantity", versionColumn: "version", permission: "inventory.stock.receive", roles: ["owner", "admin"],
      effects: "transactional_write", idempotency: "required", approval: "none", inputSchema: RECEIVE_STOCK_INPUT_SCHEMA, outputSchema: RECEIVE_STOCK_OUTPUT_SCHEMA };
    const providerManifest = validateExtensionManifest({ id: "ext_store", type: "extension", declaredPermissions: ["inventory.stock.receive"], capabilityRequirements: ["extension.gadget.read", "extension.gadget.business_action"],
      gadgets: [], daemons: [], commands: [], bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_store", version: "1.0.0",
        primitives: [{ schemaVersion: "1.0", kind: "gadget", id: "store", version: "1.0.0", permissions: [{ scope: "PROJECT_BOUND", actions: ["write"], resource: "inventory.stock.receive" }], capabilityRequirements: ["extension.gadget.business_action"], lifecycle: {},
          scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE inventory(id TEXT PRIMARY KEY,quantity INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1)",
          shared: ["inventory"], recordTypes: [recordType], businessActions: [action] }] } });
    const sharedRequirement = { id: "shared_products", kind: "shared_records", apiVersion: "1.0", scope: "project",
      binding: { from: "ext_store", gadgetId: "store", typeId: recordType.typeId, table: recordType.table, fields: recordType.fields, actionIds: ["receivestock"] },
      operations: ["read", "events", "ask_to_change.receivestock"].map(id => ({ id, input: { schemaVersion: "1.0", fields: {} }, output: { schemaVersion: "1.0", fields: {} },
        idempotency: id.startsWith("ask_to_change.") ? "required" : "none", meteringUnit: "request" })), limits: { requestsPerMinute: 60, maxConcurrent: 1, maxBytesPerOperation: 32768 } };
    const consumerManifest = validateExtensionManifest({ id: "ext_reader", type: "extension", declaredPermissions: ["extension.gadget.read"],
      capabilityRequirements: ["extension.gadget.read"], gadgets: [], daemons: [], commands: [], resourceRequirements: [sharedRequirement],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_reader", version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "canvas", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: ["extension.gadget.read"], lifecycle: {},
          layout: "DualPane.DataGrid", component: "./catalog.tsx", dynamicPage: false, gadgetReads: [{ gadgetId: "store", from: "ext_store",
            tables: ["inventory"], events: true, askToChange: ["receivestock"], recordTypes: [recordType] }] }], workerRoles: [] } });
    const publisher = { artifactSha256: "a".repeat(64), publisherId: "pub_example", publisherKeyId: "b".repeat(64),
      publisherSignature: "signed-release", publisherPayloadSha256: "c".repeat(64) };
    const install = (manifest: unknown, deferActivation = false, instanceKey = "default") => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND",
        instanceKey, gatekeeperCapabilities: ["extension.gadget.read", "extension.gadget.business_action"], ...publisher, ...(deferActivation ? { deferActivation: true } : {}) }) }));
    const providerResponse = await install(providerManifest);
    expect(providerResponse.status, await providerResponse.clone().text()).toBe(201);
    await providerResponse.json();
    const alternateProviderResponse = await install(providerManifest, false, "other_store");
    expect(alternateProviderResponse.status, await alternateProviderResponse.clone().text()).toBe(201);
    const providerId = (await alternateProviderResponse.json() as { installationId: string }).installationId;
    const readerResponse = await install(consumerManifest, true);
    expect(readerResponse.status, await readerResponse.clone().text()).toBe(201);
    const readerId = (await readerResponse.json() as { installationId: string }).installationId;
    const token = await mintInternalToken(secret, "tenant"), headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token };
    const approve = (operations: string[], tables: string[], sourceInstallationId = providerId) => space.fetch(new Request("http://space/extension-resource-grants", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: readerId, requirementId: "shared_products",
        actorId: "owner", expectedRevision: 0, operations, tables, sourceInstallationId }) }));
    expect((await approve(["read"], ["private_records"])).status).toBe(400);
    expect((await approve(["read"], ["inventory"], "removed_provider")).status).toBe(409);
    const approved = await approve(["read", "events", "ask_to_change.receivestock"], ["inventory"]);
    expect(approved.status, await approved.clone().text()).toBe(200);
    const approvedBody = await approved.json() as { shared_provider_instance_id: string; shared_provider_generation: number; revision: number;
      manifest_sha256: string; resource_sha256: string };
    expect(approvedBody).toMatchObject({ shared_provider_instance_id: providerId, shared_provider_generation: 1, revision: 1 });
    const activate = await space.fetch(new Request("http://space/extension-installation/activate", { method: "POST", headers,
      body: JSON.stringify({ installationId: readerId, extensionId: "ext_reader", version: "1.0.0", artifactSha256: publisher.artifactSha256,
        tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND" }) }));
    expect(activate.status, await activate.clone().text()).toBe(200);
    const claim = await space.fetch(new Request("http://space/extension-resource-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: readerId, requirementId: "shared_products",
        operationId: "ask_to_change.receivestock", resourceKind: "shared_records", gadgetId: "store", table: "inventory",
        manifestSha256: approvedBody.manifest_sha256, resourceSha256: approvedBody.resource_sha256, installationGeneration: 1, grantRevision: 1,
        sharedProviderInstanceId: providerId, sharedProviderGeneration: 1 }) }));
    expect(claim.status, await claim.clone().text()).toBe(200);
    const { lease_id: actionLeaseId } = await claim.json() as { lease_id: string };
    const revokePending = await space.fetch(new Request("http://space/extension-resource-grants/revoke", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: readerId, requirementId: "shared_products", actorId: "owner", expectedRevision: 1 }) }));
    expect(revokePending.status).toBe(409);
    const release = await space.fetch(new Request("http://space/extension-resource-operation/release", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: readerId, leaseId: actionLeaseId }) }));
    expect(release.status).toBe(200);
    const snapshotUrl = "http://space/extension-resource-grants?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a", instance_id: readerId });
    const snapshot = await space.fetch(new Request(snapshotUrl, { headers }));
    expect(await snapshot.json()).toMatchObject({ grants: [expect.objectContaining({ requirement_id: "shared_products", status: "approved",
      shared_provider_instance_id: providerId, shared_provider_generation: 1, operations: ["ask_to_change.receivestock", "events", "read"], tables: ["inventory"] })] });
    const revoked = await space.fetch(new Request("http://space/extension-resource-grants/revoke", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: readerId, requirementId: "shared_products",
        actorId: "owner", expectedRevision: 1 }) }));
    expect(revoked.status, await revoked.clone().text()).toBe(200);
    expect(storage.sql.exec("SELECT shared_provider_instance_id,shared_provider_generation,action FROM extension_resource_grant_events WHERE instance_id=? ORDER BY revision", readerId).toArray())
      .toEqual([{ shared_provider_instance_id: providerId, shared_provider_generation: 1, action: "approved" },
        { shared_provider_instance_id: providerId, shared_provider_generation: 1, action: "revoked" }]);
  });
  it("fails closed when a manifest declares resource operations without a host broker", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "resource-admission-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    const manifest = { id: "ext_resource_request", type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.workflow"],
      gadgets: [], daemons: [], commands: [], resourceRequirements: [{ id: "data", kind: "structured_data", apiVersion: "1.0", scope: "project",
        binding: { gadgetId: "catalog", tables: ["records"] },
        operations: [{ id: "get", input: { schemaVersion: "1.0", fields: { table: { type: "string", required: true, maxLength: 63 }, id: { type: "string", required: true, maxLength: 256 } } },
          output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } }, idempotency: "none", meteringUnit: "request" }],
        limits: { requestsPerMinute: 10, maxConcurrent: 1, maxBytesPerOperation: 32768 } }],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_resource_request", version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "gadget", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE records (id TEXT PRIMARY KEY, name TEXT NOT NULL)" },
        { schemaVersion: "1.0", kind: "workflow", id: "lookup", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./lookup.ts", steps: ["lookup"], toolNames: ["extension.gadget.get", "extension.resource.structured_data"] },
      ], workerRoles: [{ id: "lookup_role", principal: "project_member", invocation: "workflow_step", execution: "worker",
        entry: "./lookup.ts", primitiveIds: ["lookup"], gadgetActions: [{ gadgetId: "catalog", operations: ["extension.gadget.get"], tables: ["records"] }] }] } };
    const response = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND",
        gatekeeperCapabilities: ["extension.workflow"] }) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "extension_resource_capability_unavailable",
      unsupported: [{ requirementId: "data", kind: "structured_data", operations: ["get"] }] });
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_instances WHERE extension_id='ext_resource_request'").toArray()[0]?.count).toBe(0);
  });
  it("pins owner resource approvals to the exact install, supports replay/revocation, and fences active calls", async () => {
    const storage = createDOStorage(), secret = "structured-resource-grant-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active')");
    const manifest = validateExtensionManifest({ id: "ext_granted_catalog", type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.workflow"],
      gadgets: [], daemons: [], commands: [], resourceRequirements: [{ id: "records", kind: "structured_data", apiVersion: "1.0", scope: "project",
        binding: { gadgetId: "catalog", tables: ["records"] }, operations: [
          { id: "get", input: { schemaVersion: "1.0", fields: { table: { type: "string", required: true, maxLength: 63 }, id: { type: "string", required: true, maxLength: 256 } } },
            output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } }, idempotency: "none", meteringUnit: "request" },
          { id: "insert", input: { schemaVersion: "1.0", fields: { table: { type: "string", required: true, maxLength: 63 }, recordJson: { type: "string", required: true, maxLength: 32768 } } },
            output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } }, idempotency: "required", meteringUnit: "request" },
        ], limits: { requestsPerMinute: 2, maxConcurrent: 1, maxBytesPerOperation: 32768 } }, {
        id: "attachments", kind: "objects", apiVersion: "1.0", scope: "project",
        operations: [
          { id: "get", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 } } },
            output: { schemaVersion: "1.0", fields: { found: { type: "boolean", required: true }, dataBase64: { type: "string", maxLength: 87384 },
              contentType: { type: "string", maxLength: 128 }, size: { type: "number", required: true, minimum: 0, maximum: 65536 },
              sha256: { type: "string", maxLength: 64 } } }, idempotency: "none", meteringUnit: "byte" },
          { id: "put", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 },
            dataBase64: { type: "string", required: true, maxLength: 87384 }, contentType: { type: "string", required: true, maxLength: 128 } } },
            output: { schemaVersion: "1.0", fields: { stored: { type: "boolean", required: true },
              size: { type: "number", required: true, minimum: 0, maximum: 65536 }, sha256: { type: "string", required: true, maxLength: 64 } } },
            idempotency: "required", meteringUnit: "byte" },
          { id: "delete", input: { schemaVersion: "1.0", fields: { key: { type: "string", required: true, maxLength: 128 } } },
            output: { schemaVersion: "1.0", fields: { deleted: { type: "boolean", required: true } } }, idempotency: "required", meteringUnit: "request" },
        ],
        limits: { requestsPerMinute: 40, maxConcurrent: 1, maxBytesPerOperation: 128 * 1024 },
      }, {
        id: "background", kind: "jobs", apiVersion: "1.0", scope: "project", binding: { workflowIds: ["process_job"] },
        operations: [
          { id: "enqueue", input: { schemaVersion: "1.0", fields: { workflowId: { type: "string", required: true, maxLength: 64 },
            paramsJson: { type: "string", maxLength: 8192 }, deadlineSeconds: { type: "number", minimum: 1, maximum: 3600 } } },
            output: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 }, status: { type: "string", required: true, maxLength: 16 } } },
            idempotency: "required", meteringUnit: "job" },
          { id: "status", input: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 } } },
            output: { schemaVersion: "1.0", fields: { jobId: { type: "string", required: true, maxLength: 128 },
              status: { type: "string", required: true, maxLength: 16 }, attempt: { type: "number", required: true, minimum: 0, maximum: 5 } } },
            idempotency: "none", meteringUnit: "request" },
        ], limits: { requestsPerMinute: 2, maxConcurrent: 1, maxBytesPerOperation: 8192 },
      }, {
        id: "knowledge_search", kind: "knowledge", apiVersion: "1.0", scope: "project", binding: { publicationIds: ["owner_docs"] },
        operations: [{ id: "search", input: { schemaVersion: "1.0", fields: {
          publicationId: { type: "string", required: true, maxLength: 64 }, query: { type: "string", required: true, maxLength: 1000 },
          topK: { type: "number", minimum: 1, maximum: 3 },
        } }, output: { schemaVersion: "1.0", fields: { resultJson: { type: "string", required: true, maxLength: 32768 } } },
        idempotency: "none", meteringUnit: "request" }],
        limits: { requestsPerMinute: 10, maxConcurrent: 1, maxBytesPerOperation: 4096 },
      }],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_granted_catalog", version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "gadget", id: "catalog", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          scope: "PROJECT_BOUND", schemaSql: "CREATE TABLE records(id TEXT PRIMARY KEY, name TEXT NOT NULL)" },
        { schemaVersion: "1.0", kind: "workflow", id: "lookup", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./lookup.ts", steps: ["lookup"], toolNames: ["extension.gadget.get", "extension.gadget.insert",
            "extension.resource.structured_data", "extension.resource.objects"] },
        { schemaVersion: "1.0", kind: "workflow", id: "request_jobs", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./request.ts", steps: ["enqueue"], toolNames: ["extension.resource.jobs"] },
        { schemaVersion: "1.0", kind: "workflow", id: "process_job", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./process.ts", steps: ["process"], toolNames: [] },
        { schemaVersion: "1.0", kind: "workflow", id: "search_knowledge", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          executionMode: "headless", entry: "./knowledge.ts", steps: ["search"], toolNames: ["extension.resource.knowledge"] },
      ], workerRoles: [
        { id: "lookup_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./lookup.ts",
          primitiveIds: ["lookup"], gadgetActions: [{ gadgetId: "catalog", operations: ["extension.gadget.get", "extension.gadget.insert"], tables: ["records"] }] },
        { id: "request_jobs_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./request.ts", primitiveIds: ["request_jobs"] },
        { id: "process_job_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./process.ts", primitiveIds: ["process_job"] },
        { id: "knowledge_role", principal: "project_member", invocation: "workflow_step", execution: "worker", entry: "./knowledge.ts", primitiveIds: ["search_knowledge"] },
      ] },
    }, { gatekeeperCapabilities: ["extension.workflow"] });
    const artifactSha256 = "a".repeat(64), publisher = { publisherId: "pub_example", publisherKeyId: "b".repeat(64),
      publisherSignature: "signed-release", publisherPayloadSha256: "c".repeat(64) };
    const install = (projectId: string) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "installer", tenantId: "tenant", spaceId: "space", projectId, scope: "PROJECT_BOUND",
        gatekeeperCapabilities: ["extension.workflow"], artifactSha256, ...publisher, deferActivation: true }) }));
    const installed = await install("project-a");
    expect(installed.status, await installed.clone().text()).toBe(201);
    const { installationId } = await installed.json() as { installationId: string };
    const token = await mintInternalToken(secret, "tenant");
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token };
    const grantsUrl = "http://space/extension-resource-grants?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a", instance_id: installationId });
    const snapshot = await space.fetch(new Request(grantsUrl, { headers }));
    expect(await snapshot.json()).toMatchObject({ installation: { instance_id: installationId, status: "staging", generation: 1 },
      requirements: expect.arrayContaining([expect.objectContaining({ requirement_id: "records", kind: "structured_data", requested_tables: ["records"] }),
        expect.objectContaining({ requirement_id: "attachments", kind: "objects", requested_tables: [] }),
        expect.objectContaining({ requirement_id: "background", kind: "jobs", requested_tables: [], requested_workflows: ["process_job"] }),
        expect.objectContaining({ requirement_id: "knowledge_search", kind: "knowledge", requested_tables: [], requested_publications: ["owner_docs"] })]),
      budget: { max_run_credits: 200, monthly_credits: 1000, revision: 1, installation_generation: 1, approved_by: "system:extension_install_default" },
      grants: [], object_usage: { object_count: 0, bytes: 0 }, operation_usage: [],
      dependency_inventory: { declared: [], resolved: true, active: [] } });
    const setBudget = (expectedRevision: number, maxRunCredits = 25, monthlyCredits = 250) => space.fetch(new Request("http://space/extension-resource-budget", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        actorId: "owner", expectedRevision, maxRunCredits, monthlyCredits }) }));
    // MS-17: install seeds the default policy at revision 1, so the owner's first write expects revision 1.
    const budget = await setBudget(1);
    expect(budget.status, await budget.clone().text()).toBe(200);
    expect(await budget.json()).toMatchObject({ instance_id: installationId, installation_generation: 1, max_run_credits: 25, monthly_credits: 250, revision: 2, approved_by: "owner" });
    expect(await (await setBudget(1)).json()).toMatchObject({ replayed: true, revision: 2 });
    expect((await setBudget(1, 26, 250)).status).toBe(409);
    expect((await setBudget(1, 251, 250)).status).toBe(403);
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_installation_budget_events WHERE instance_id=?", installationId).toArray()[0]?.count).toBe(2);
    const approve = (expectedRevision: number, operations = ["get"]) => space.fetch(new Request("http://space/extension-resource-grants", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "records", actorId: "owner", expectedRevision, operations, tables: ["records"] }) }));
    const approved = await approve(0);
    expect(approved.status, await approved.clone().text()).toBe(200);
    const approvedBody = await approved.json() as { revision: number; manifest_sha256: string; resource_sha256: string; installation_generation: number };
    expect(approvedBody).toMatchObject({ revision: 1, installation_generation: 1 });
    expect(await (await approve(0)).json()).toMatchObject({ replayed: true, revision: 1 });
    expect((await approve(0, ["get", "insert"])).status).toBe(409);
    const approveObjects = (expectedRevision: number, tables: string[] = []) => space.fetch(new Request("http://space/extension-resource-grants", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "attachments", actorId: "owner", expectedRevision, operations: ["get", "put", "delete"], tables }) }));
    expect((await approveObjects(0, ["records"])).status).toBe(400);
    const approvedObjectBody = await (await approveObjects(0)).json() as { status: string; revision: number; manifest_sha256: string;
      resource_sha256: string; installation_generation: number };
    expect(approvedObjectBody).toMatchObject({ status: "approved", revision: 1, tables: [] });
    const approveJobs = (expectedRevision: number, operations = ["enqueue", "status"], tables: string[] = []) => space.fetch(new Request("http://space/extension-resource-grants", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "background", actorId: "owner", expectedRevision, operations, tables }) }));
    expect((await approveJobs(0, ["enqueue", "status"], ["records"])).status).toBe(400);
    const approvedJobsResponse = await approveJobs(0);
    expect(approvedJobsResponse.status, await approvedJobsResponse.clone().text()).toBe(200);
    const approvedJobsBody = await approvedJobsResponse.json() as { manifest_sha256: string; resource_sha256: string; installation_generation: number; revision: number };
    expect(approvedJobsBody).toMatchObject({ revision: 1, installation_generation: 1 });
    expect(await (await approveJobs(0)).json()).toMatchObject({ replayed: true, revision: 1 });
    const approveKnowledge = (expectedRevision: number, operations = ["search"], tables: string[] = []) => space.fetch(new Request("http://space/extension-resource-grants", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "knowledge_search", actorId: "owner", expectedRevision, operations, tables }) }));
    expect((await approveKnowledge(0, ["search"], ["records"])).status).toBe(400);
    const approvedKnowledge = await approveKnowledge(0);
    expect(approvedKnowledge.status, await approvedKnowledge.clone().text()).toBe(200);
    const approvedKnowledgeBody = await approvedKnowledge.json() as { manifest_sha256: string; resource_sha256: string; installation_generation: number; revision: number };
    expect(approvedKnowledgeBody).toMatchObject({ installation_generation: 1, revision: 1 });
    const wrongProject = await space.fetch(new Request("http://space/extension-resource-grants?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-b", instance_id: installationId }), { headers }));
    expect(wrongProject.status).toBe(404);
    storage.sql.exec("UPDATE extension_resource_grants SET operations_json='[\"delete\"]' WHERE instance_id=? AND requirement_id='records'", installationId);
    const invalidOperationGrant = await space.fetch(new Request("http://space/extension-installation/activate", { method: "POST", headers,
      body: JSON.stringify({ installationId, extensionId: manifest.id, version: "1.0.0", artifactSha256, tenantId: "tenant", spaceId: "space",
        projectId: "project-a", scope: "PROJECT_BOUND" }) }));
    expect(await invalidOperationGrant.json()).toMatchObject({ error_code: "extension_resource_owner_approval_required", requirement_id: "records" });
    storage.sql.exec("UPDATE extension_resource_grants SET operations_json='[\"get\"]',tables_json='[\"private_records\"]' WHERE instance_id=? AND requirement_id='records'", installationId);
    const invalidTableGrant = await space.fetch(new Request("http://space/extension-installation/activate", { method: "POST", headers,
      body: JSON.stringify({ installationId, extensionId: manifest.id, version: "1.0.0", artifactSha256, tenantId: "tenant", spaceId: "space",
        projectId: "project-a", scope: "PROJECT_BOUND" }) }));
    expect(await invalidTableGrant.json()).toMatchObject({ error_code: "extension_resource_owner_approval_required", requirement_id: "records" });
    storage.sql.exec("UPDATE extension_resource_grants SET tables_json='[\"records\"]' WHERE instance_id=? AND requirement_id='records'", installationId);
    const activation = await space.fetch(new Request("http://space/extension-installation/activate", { method: "POST", headers,
      body: JSON.stringify({ installationId, extensionId: manifest.id, version: "1.0.0", artifactSha256, tenantId: "tenant", spaceId: "space",
        projectId: "project-a", scope: "PROJECT_BOUND" }) }));
    expect(activation.status).toBe(409);
    const activationBody = await activation.json();
    expect(activationBody).toMatchObject({ error_code: "extension_resource_capability_unavailable" });
    expect(activationBody).toMatchObject({ unsupported: expect.arrayContaining([
      expect.objectContaining({ requirementId: "records", kind: "structured_data", operations: ["get", "insert"] }),
      expect.objectContaining({ requirementId: "attachments", kind: "objects", operations: ["get", "put", "delete"] }),
      expect.objectContaining({ requirementId: "background", kind: "jobs", operations: ["enqueue", "status"] }),
      expect.objectContaining({ requirementId: "knowledge_search", kind: "knowledge", operations: ["search"] }),
    ]) });

    // Exercise the operation fence independently of the unavailable runtime activation gate.
    storage.sql.exec("UPDATE extension_instances SET status='active' WHERE instance_id=?", installationId);
    const workflowInstallationUrl = "http://space/workflow-installation?" + new URLSearchParams({
      tenant_id: "tenant", space_id: "space", instance_id: installationId,
    });
    const workflowSnapshot = await space.fetch(new Request(workflowInstallationUrl, { headers }));
    expect(await workflowSnapshot.json()).toMatchObject({ budget: { max_run_credits: 25, monthly_credits: 250, revision: 2, installation_generation: 1 } });
    expect((await setBudget(2, 20, 200)).status).toBe(200);
    const updatedWorkflowSnapshot = await space.fetch(new Request(workflowInstallationUrl, { headers }));
    expect(await updatedWorkflowSnapshot.json()).toMatchObject({ budget: { max_run_credits: 20, monthly_credits: 200, revision: 3, installation_generation: 1 } });
    const claimObject = (operationId: string) => space.fetch(new Request("http://space/extension-resource-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId, requirementId: "attachments",
        operationId, resourceKind: "objects", gadgetId: "objects", table: "objects", manifestSha256: approvedObjectBody.manifest_sha256,
        resourceSha256: approvedObjectBody.resource_sha256, installationGeneration: 1, grantRevision: 1 }) }));
    const claimJob = (operationId: string) => space.fetch(new Request("http://space/extension-resource-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId, requirementId: "background",
        operationId, resourceKind: "jobs", gadgetId: "jobs", table: "jobs", manifestSha256: approvedJobsBody.manifest_sha256,
        resourceSha256: approvedJobsBody.resource_sha256, installationGeneration: 1, grantRevision: 1 }) }));
    const claimKnowledge = () => space.fetch(new Request("http://space/extension-resource-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId, requirementId: "knowledge_search",
        operationId: "search", resourceKind: "knowledge", gadgetId: "knowledge", table: "owner_docs",
        manifestSha256: approvedKnowledgeBody.manifest_sha256, resourceSha256: approvedKnowledgeBody.resource_sha256,
        installationGeneration: 1, grantRevision: 1 }) }));
    const jobClaim = await claimJob("enqueue");
    expect(jobClaim.status, await jobClaim.clone().text()).toBe(200);
    const { lease_id: jobLeaseId } = await jobClaim.json() as { lease_id: string };
    expect((await claimJob("enqueue")).status).toBe(429);
    const knowledgeClaim = await claimKnowledge();
    expect(knowledgeClaim.status, await knowledgeClaim.clone().text()).toBe(200);
    const { lease_id: knowledgeLeaseId } = await knowledgeClaim.json() as { lease_id: string };
    expect((await claimKnowledge()).status).toBe(429);
    const releaseLease = (lease: string) => space.fetch(new Request("http://space/extension-resource-operation/release", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId, leaseId: lease }) }));
    expect(await (await releaseLease(jobLeaseId)).json()).toMatchObject({ released: true, status: "released" });
    expect(await (await releaseLease(knowledgeLeaseId)).json()).toMatchObject({ released: true, status: "released" });
    const jobStatusClaim = await claimJob("status");
    expect(jobStatusClaim.status, await jobStatusClaim.clone().text()).toBe(200);
    const { lease_id: jobStatusLeaseId } = await jobStatusClaim.json() as { lease_id: string };
    expect(await (await releaseLease(jobStatusLeaseId)).json()).toMatchObject({ released: true, status: "released" });
    expect((await claimJob("status")).status).toBe(429);
    const ownerUsage = await space.fetch(new Request(grantsUrl, { headers }));
    expect(await ownerUsage.json()).toMatchObject({ operation_usage: expect.arrayContaining([
      expect.objectContaining({ lease_id: jobLeaseId, requirement_id: "background", operation_id: "enqueue", table_name: "jobs",
        grant_revision: 1, status: "released" }),
      expect.objectContaining({ lease_id: knowledgeLeaseId, requirement_id: "knowledge_search", operation_id: "search", table_name: "owner_docs",
        grant_revision: 1, status: "released" }),
      expect.objectContaining({ lease_id: jobStatusLeaseId, requirement_id: "background", operation_id: "status", table_name: "jobs",
        grant_revision: 1, status: "released" }),
    ]) });
    const putClaim = await claimObject("put");
    expect(putClaim.status, await putClaim.clone().text()).toBe(200);
    const { lease_id: putLeaseId } = await putClaim.json() as { lease_id: string };
    const revokeObject = (expectedRevision: number) => space.fetch(new Request("http://space/extension-resource-grants/revoke", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "attachments", actorId: "owner", expectedRevision }) }));
    expect((await revokeObject(1)).status).toBe(409);
    const objectInput = { key: "notes/readme.txt", dataBase64: "aGVsbG8=", contentType: "text/plain" };
    const objectOperation = (operationId: string, leaseId: string, input: unknown) => space.fetch(new Request("http://space/extension-object-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "attachments", operationId, leaseId, manifestSha256: approvedObjectBody.manifest_sha256,
        resourceSha256: approvedObjectBody.resource_sha256, installationGeneration: 1, grantRevision: 1, input }) }));
    expect(await (await objectOperation("put", putLeaseId, objectInput)).json()).toMatchObject({ stored: true, size: 5, sha256: expect.any(String) });
    expect((await objectOperation("put", putLeaseId, objectInput)).status).toBe(403);
    expect(await (await releaseLease(putLeaseId)).json()).toMatchObject({ released: true });
    const objectUsageSnapshot = await space.fetch(new Request(grantsUrl, { headers }));
    expect(await objectUsageSnapshot.json()).toMatchObject({ object_usage: { object_count: 1, bytes: 5 } });
    const getClaim = await claimObject("get");
    const { lease_id: getLeaseId } = await getClaim.json() as { lease_id: string };
    expect(await (await objectOperation("get", getLeaseId, { key: objectInput.key })).json()).toMatchObject({ found: true,
      dataBase64: objectInput.dataBase64, contentType: objectInput.contentType, size: 5 });
    expect(await (await releaseLease(getLeaseId)).json()).toMatchObject({ released: true });
    const invalidKeyClaim = await claimObject("get");
    const { lease_id: invalidKeyLeaseId } = await invalidKeyClaim.json() as { lease_id: string };
    expect((await objectOperation("get", invalidKeyLeaseId, { key: "../other-tenant" })).status).toBe(400);
    await releaseLease(invalidKeyLeaseId);
    const deleteClaim = await claimObject("delete");
    const { lease_id: deleteLeaseId } = await deleteClaim.json() as { lease_id: string };
    expect(await (await objectOperation("delete", deleteLeaseId, { key: objectInput.key })).json()).toEqual({ deleted: true });
    await releaseLease(deleteLeaseId);
    const cleanupClaim = await claimObject("put");
    const { lease_id: cleanupLeaseId } = await cleanupClaim.json() as { lease_id: string };
    await objectOperation("put", cleanupLeaseId, objectInput);
    await releaseLease(cleanupLeaseId);
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM extension_resource_objects WHERE instance_id=?", installationId).toArray())
      .toEqual([{ count: 1 }]);
    const maximumObjectInput = { key: "quota/item.bin", dataBase64: btoa("x".repeat(64 * 1024)), contentType: "application/octet-stream" };
    for (let index = 0; index < 7; index++) {
      const quotaClaim = await claimObject("put");
      const { lease_id: quotaLeaseId } = await quotaClaim.json() as { lease_id: string };
      expect(await (await objectOperation("put", quotaLeaseId, { ...maximumObjectInput, key: `quota/item-${index}.bin` })).json())
        .toMatchObject({ stored: true, size: 64 * 1024 });
      await releaseLease(quotaLeaseId);
    }
    const overQuotaClaim = await claimObject("put");
    const { lease_id: overQuotaLeaseId } = await overQuotaClaim.json() as { lease_id: string };
    const overQuota = await objectOperation("put", overQuotaLeaseId, { ...maximumObjectInput, key: "quota/item-over.bin" });
    expect(overQuota.status).toBe(413);
    expect(await overQuota.json()).toMatchObject({ error_code: "extension_object_quota_exceeded" });
    await releaseLease(overQuotaLeaseId);

    const claim = () => space.fetch(new Request("http://space/extension-resource-operation", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId, requirementId: "records",
        operationId: "get", gadgetId: "catalog", table: "records", manifestSha256: approvedBody.manifest_sha256,
        resourceSha256: approvedBody.resource_sha256, installationGeneration: 1, grantRevision: 1 }) }));
    const claimed = await claim();
    expect(claimed.status, await claimed.clone().text()).toBe(200);
    const { lease_id: leaseId } = await claimed.json() as { lease_id: string };
    expect((await claim()).status).toBe(429);
    const revoke = (expectedRevision: number) => space.fetch(new Request("http://space/extension-resource-grants/revoke", { method: "POST", headers,
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        requirementId: "records", actorId: "owner", expectedRevision }) }));
    expect((await revoke(1)).status).toBe(409);
    expect(await (await releaseLease(leaseId)).json()).toMatchObject({ released: true, status: "released" });
    const secondLeaseResponse = await claim();
    expect(secondLeaseResponse.status, await secondLeaseResponse.clone().text()).toBe(200);
    const { lease_id: secondLeaseId } = await secondLeaseResponse.json() as { lease_id: string };
    expect(await (await releaseLease(secondLeaseId)).json()).toMatchObject({ released: true, status: "released" });
    const rateLimited = await claim();
    expect(rateLimited.status).toBe(429);
    expect(await rateLimited.json()).toMatchObject({ error_code: "extension_resource_rate_limit" });
    storage.sql.exec("UPDATE extension_instances SET generation=2 WHERE instance_id=?", installationId);
    expect((await claim()).status).toBe(409);
    expect(await (await space.fetch(new Request(grantsUrl, { headers })).then(response => response.json())).budget).toBeNull();
    const revoked = await revoke(1);
    expect(revoked.status, await revoked.clone().text()).toBe(200);
    expect(await revoked.json()).toMatchObject({ status: "revoked", revision: 2 });
    expect(await (await revoke(1)).json()).toMatchObject({ replayed: true, revision: 2 });
    const current = await space.fetch(new Request(grantsUrl, { headers }));
    expect(await current.json()).toMatchObject({ grants: expect.arrayContaining([
      expect.objectContaining({ requirement_id: "records", status: "revoked", revision: 2, installation_generation: 1 }),
      expect.objectContaining({ requirement_id: "attachments", status: "approved", revision: 1, tables: [] }),
      expect.objectContaining({ requirement_id: "background", status: "approved", revision: 1, operations: ["enqueue", "status"], tables: [] }),
    ]) });
    const removed = await space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space",
      project_id: "project-a", instance_id: installationId }), { method: "DELETE" }));
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM extension_resource_objects WHERE instance_id=?", installationId).toArray())
      .toEqual([{ count: 0 }]);
  });
  it("rechecks exact dependency closure at runtime and blocks removing an active dependency", async () => {
    const storage = createDOStorage(), secret = "extension-dependency-runtime-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const released = (id: string, dependencies: unknown[] = []) => ({ id, type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"],
      gadgets: [], daemons: [], commands: [], ...(dependencies.length ? { dependencies } : {}),
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id, version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "channel", id: "handler", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          provider: "whatsapp", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"] },
      ] } });
    const dependencyManifest = validateExtensionManifest(released("ext_dependency"));
    const dependencyDigest = await digestExtensionManifest(dependencyManifest);
    const install = (manifest: unknown, deferActivation = false) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND",
        gatekeeperCapabilities: ["channel.invoke"], artifactSha256: "a".repeat(64), deferActivation }) }));
    const dependencyInstall = await install(dependencyManifest);
    expect(dependencyInstall.status).toBe(201);
    const dependencyInstallationId = (await dependencyInstall.json() as { installationId: string }).installationId;
    const rootManifest = validateExtensionManifest(released("ext_dependency_root", [
      { extensionId: "ext_dependency", version: "1.0.0", manifestSha256: dependencyDigest },
    ]));
    const rootInstall = await install(rootManifest, true);
    expect(rootInstall.status, await rootInstall.clone().text()).toBe(201);
    const rootInstallationId = (await rootInstall.json() as { installationId: string }).installationId;
    const lookup = () => space.fetch(new Request("http://space/workflow-installation?" + new URLSearchParams({ instance_id: rootInstallationId, tenant_id: "tenant", space_id: "space" })));
    const token = await mintInternalToken(secret, "tenant");
    const activate = () => space.fetch(new Request("http://space/extension-installation/activate", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId: rootInstallationId, extensionId: "ext_dependency_root", version: "1.0.0", artifactSha256: "a".repeat(64),
        tenantId: "tenant", spaceId: "space", scope: "PROJECT_BOUND", projectId: "project-a" }) }));
    storage.sql.exec("UPDATE extension_instances SET status='removed' WHERE instance_id=?", dependencyInstallationId);
    const blockedActivation = await activate();
    expect(blockedActivation.status).toBe(409);
    expect(await blockedActivation.json()).toMatchObject({ error_code: "staged_extension_dependency_unresolved" });
    storage.sql.exec("UPDATE extension_instances SET status='active',removed_at=NULL WHERE instance_id=?", dependencyInstallationId);
    expect((await activate()).status).toBe(200);
    expect(await (await lookup()).json()).toMatchObject({ dependenciesResolved: true, release: { signatureValid: true, dependenciesResolved: true } });

    const removeDependency = () => space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ instance_id: dependencyInstallationId,
      tenant_id: "tenant", space_id: "space", project_id: "project-a" }), { method: "DELETE" }));
    const blockedRemoval = await removeDependency();
    expect(blockedRemoval.status).toBe(409);
    expect(await blockedRemoval.json()).toMatchObject({ error_code: "extension_required_by_installed_package", required_by: [rootInstallationId] });

    storage.sql.exec("UPDATE extension_instances SET status='removed' WHERE instance_id=?", dependencyInstallationId);
    expect(await (await lookup()).json()).toMatchObject({ dependenciesResolved: false, release: { signatureValid: true, dependenciesResolved: false } });
  });

  it("lists space-shared channel installations separately from project channel installations", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "channel-list-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const channelManifest = (id: string) => ({ id, type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id, version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "channel", id: "phone", version: "1.0.0", provider: "phone", handlerScript: "./phone.ts", context: "channel_only",
          permissions: [], capabilityRequirements: [], lifecycle: {}, inboundEvents: ["message.received"], outboundEvents: ["message.reply"] },
      ] } });
    const install = (id: string, scope: "SPACE_SHARED" | "PROJECT_BOUND") => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: channelManifest(id), installedBy: "owner", tenantId: "tenant", spaceId: "space", ...(scope === "PROJECT_BOUND" ? { projectId: "project-a" } : {}), scope, gatekeeperCapabilities: ["channel.invoke"], artifactSha256: "a".repeat(64) }) }));
    expect((await install("ext_space_phone", "SPACE_SHARED")).status).toBe(201);
    expect((await install("ext_project_phone", "PROJECT_BOUND")).status).toBe(201);

    const shared = await space.fetch(new Request("http://space/channel-installations?tenant_id=tenant&space_id=space"));
    expect(await shared.json()).toMatchObject({ installations: [expect.objectContaining({ extension_id: "ext_space_phone", scope: "SPACE_SHARED" })] });
    const project = await space.fetch(new Request("http://space/channel-installations?tenant_id=tenant&space_id=space&project_id=project-a"));
    expect(await project.json()).toMatchObject({ installations: [expect.objectContaining({ extension_id: "ext_project_phone", scope: "PROJECT_BOUND" })] });
  });

  it("requires owner-approved per-installation grants and exposes only approved access to workers", async () => {
    const storage = createDOStorage(), secret = "filesystem-grant-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const manifest = { id: "ext_shared_drive_demo", type: "extension", declaredPermissions: [], capabilityRequirements: ["space.shared.read", "space.shared.write"],
      gadgets: [{ id: "shared_console", name: "Shared Console", viewportComponent: "./console.ts", scope: "SPACE_SHARED", gadgetTier: 3, defaultSchemaSql: "" }],
      daemons: [], commands: [], shared_filesystem: [{ path: "/space/shared/dropzones/audio/", access: "READ_WRITE" }] };
    const install = (approvedSharedFilesystem: Array<{ path: string; access: "READ" | "READ_WRITE" }> = []) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: manifest.capabilityRequirements, approvedSharedFilesystem }) }));
    const first = await install(); expect(first.status).toBe(201);
    const { installationId } = await first.json() as { installationId: string };
    const appList = await space.fetch(new Request("http://space/space-shared-extensions?tenant_id=tenant&space_id=space"));
    expect(await appList.json()).toMatchObject({ apps: [expect.objectContaining({ capabilities: [], requested_shared_filesystem: manifest.shared_filesystem, approved_shared_filesystem: [] })] });
    const lookup = () => space.fetch(new Request("http://space/workflow-installation?" + new URLSearchParams({ instance_id: installationId, tenant_id: "tenant", space_id: "space" })));
    expect(await (await lookup()).json()).toMatchObject({ approved_shared_filesystem: [] });
    const token = await mintInternalToken(secret, "tenant");
    const update = (grants: Array<{ path: string; access: "READ" | "READ_WRITE" }>) => space.fetch(new Request("http://space/extension-shared-filesystem-grants", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, approvedBy: "owner", grants }),
    }));
    expect((await update([{ path: "/space/shared/unrequested/", access: "READ" }])).status).toBe(400);
    expect((await update([{ path: "/space/shared/dropzones/audio/", access: "READ" }])).status).toBe(200);
    expect(await (await lookup()).json()).toMatchObject({ approved_shared_filesystem: [{ path: "/space/shared/dropzones/audio/", access: "READ" }] });
    const containerList = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=owner&project_id="));
    expect(await containerList.json()).toMatchObject({ installations: [expect.objectContaining({ approved_shared_filesystem: [{ path: "/space/shared/dropzones/audio/", access: "READ" }] })] });
    await update([]);
    expect(await (await lookup()).json()).toMatchObject({ approved_shared_filesystem: [] });
  });

  it("host-signs immutable bundle releases and only rolls back to a verified recorded version", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "release-test-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const bundleManifest = (version: string) => ({ id: "ext_versioned", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_versioned", version, primitives: [{ schemaVersion: "1.0", kind: "channel", id: "handler", version, permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "whatsapp", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"] }] } });
    const call = async (version: string, upgrade = false) => {
      const current = upgrade ? storage.sql.exec<{ generation: number; release_version: string; manifest_json: string }>(
        `SELECT i.generation,i.release_version,m.manifest_json FROM extension_instances i JOIN extension_installation_manifests m ON m.instance_id=i.instance_id WHERE i.extension_id='ext_versioned'`).toArray()[0] : undefined;
      const expected = current ? { expectedCurrentGeneration: current.generation, expectedCurrentVersion: current.release_version,
        expectedCurrentManifestSha256: await digestExtensionManifest(validateExtensionManifest(JSON.parse(current.manifest_json))) } : {};
      return space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest: bundleManifest(version), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["channel.invoke"], artifactSha256: "a".repeat(64), upgrade, ...expected }) }));
    };
    const first = await call("1.0.0");
    expect(first.status).toBe(201);
    const firstResult = await first.json() as { installationId: string };
    const installationId = firstResult.installationId;
    const retry = await call("1.0.0");
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ installationId });
    expect(firstResult).toMatchObject({ release: { version: "1.0.0", artifactSha256: "a".repeat(64), signer: "naelao-host", hostSignature: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    expect((await call("2.0.0")).status).toBe(409);
    expect((await call("2.0.0", true)).status).toBe(409);
    expect(storage.sql.exec("SELECT release_version FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.0.0" }]);
    const token = await mintInternalToken("release-test-secret", "tenant");
    const leaseRequest = (action: "acquire" | "release") => space.fetch(new Request("http://space/extension-runtime-work", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action, tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        workId: "update-race", workKind: "channel" }) }));
    expect((await leaseRequest("acquire")).status).toBe(200);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", installationId);
    const undrainedUpgrade = await call("2.0.0", true);
    expect(undrainedUpgrade.status).toBe(409);
    expect(await undrainedUpgrade.json()).toMatchObject({ error: "extension_runtime_work_not_drained" });
    await leaseRequest("release");
    expect((await call("2.0.0", true)).status).toBe(201);
    const releases = await space.fetch(new Request("http://space/extension-releases?extension_id=ext_versioned"));
    expect(await releases.json()).toMatchObject({ releases: expect.arrayContaining([
      expect.objectContaining({ version: "2.0.0", signatureValid: true }), expect.objectContaining({ version: "1.0.0", signatureValid: true }),
    ]) });
    const rollbackRequest = () => space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      extensionId: "ext_versioned", version: "1.0.0", installationId, tenantId: "tenant", spaceId: "space", projectId: "project-a", expectedCurrentVersion: "2.0.0",
    }) }));
    expect((await rollbackRequest()).status).toBe(409);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", installationId);
    const rollback = await rollbackRequest();
    expect(rollback.status).toBe(200);
    expect(await rollback.json()).toMatchObject({ rolledBack: true, manifest: { bundle: { version: "1.0.0" } } });
    const runtime = await space.fetch(new Request("http://space/workflow-installation?" + new URLSearchParams({ instance_id: installationId, tenant_id: "tenant", space_id: "space", include_disabled: "1" })));
    expect(await runtime.json()).toMatchObject({ manifest: { bundle: { version: "1.0.0" } } });
  });

  it("keeps sibling project installs on their pinned release when one instance upgrades", async () => {
    const storage = Object.assign(createDOStorage(), { get: async () => undefined }), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "release-pin-test-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active'),('project-c','space','C','active')");
    const bundleManifest = (version: string) => ({ id: "ext_pinned", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_pinned", version, primitives: [{ schemaVersion: "1.0", kind: "channel", id: "handler", version, permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "whatsapp", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"] }] } });
    const install = async (projectId: string, version: string, upgrade = false) => {
      const current = upgrade ? storage.sql.exec<{ generation: number; release_version: string; manifest_json: string }>(
        "SELECT i.generation,i.release_version,m.manifest_json FROM extension_instances i JOIN extension_installation_manifests m ON m.instance_id=i.instance_id WHERE i.project_id=?", projectId).toArray()[0] : undefined;
      const expected = current ? { expectedCurrentGeneration: current.generation, expectedCurrentVersion: current.release_version,
        expectedCurrentManifestSha256: await digestExtensionManifest(validateExtensionManifest(JSON.parse(current.manifest_json))) } : {};
      return space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest: bundleManifest(version), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId, scope: "PROJECT_BOUND", gatekeeperCapabilities: ["channel.invoke"], artifactSha256: version.startsWith("1") ? "1".repeat(64) : "2".repeat(64), upgrade, ...expected }) }));
    };
    expect((await install("project-a", "1.0.0")).status).toBe(201);
    expect((await install("project-b", "1.0.0")).status).toBe(201);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE extension_id='ext_pinned' AND project_id='project-a'");
    expect((await install("project-a", "2.0.0", true)).status).toBe(201);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE extension_id='ext_pinned' AND project_id='project-b'");
    expect((await install("project-b", "2.0.0", true)).status).toBe(201);
    const lookup = (projectId: string) => space.fetch(new Request("http://space/channel-installations?tenant_id=tenant&space_id=space&project_id=" + projectId));
    expect(await (await lookup("project-a")).json()).toMatchObject({ installations: [{ version: "2.0.0" }] });
    expect(await (await lookup("project-b")).json()).toMatchObject({ installations: [{ version: "2.0.0" }] });
    expect((await install("project-c", "1.0.0")).status).toBe(201);
    expect(await (await lookup("project-c")).json()).toMatchObject({ installations: [{ version: "1.0.0" }] });
    const projectAInstances = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_pinned"));
    const projectAInstall = (await projectAInstances.json() as { installations: Array<{ instance_id: string; project_id: string | null; release_version: string | null }> }).installations
      .find(item => item.project_id === "project-a");
    expect(projectAInstall).toBeDefined();
    const rollbackFor = (tenantId: string, expectedCurrentVersion: string | null) => space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      extensionId: "ext_pinned", version: "1.0.0", installationId: projectAInstall!.instance_id, tenantId, spaceId: "space", projectId: "project-a", expectedCurrentVersion,
    }) }));
    expect((await rollbackFor("other-tenant", "2.0.0")).status).toBe(404);
    expect((await rollbackFor("tenant", "1.0.0")).status).toBe(409);
    const rollback = await space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      extensionId: "ext_pinned", version: "1.0.0", installationId: projectAInstall!.instance_id, tenantId: "tenant", spaceId: "space", projectId: "project-a", expectedCurrentVersion: "2.0.0",
    }) }));
    expect(rollback.status).toBe(409);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", projectAInstall!.instance_id);
    const confirmedRollback = await space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      extensionId: "ext_pinned", version: "1.0.0", installationId: projectAInstall!.instance_id, tenantId: "tenant", spaceId: "space", projectId: "project-a", expectedCurrentVersion: "2.0.0",
    }) }));
    expect(confirmedRollback.status).toBe(200);
    expect(await (await lookup("project-b")).json()).toMatchObject({ installations: [{ version: "2.0.0" }] });
    const inventory = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_pinned"));
    expect(await inventory.json()).toMatchObject({ installations: expect.arrayContaining([
      expect.objectContaining({ project_id: "project-a", release_version: "1.0.0" }),
      expect.objectContaining({ project_id: "project-b", release_version: "2.0.0" }),
    ]) });
    const template = await space.exportBlueprint("space", { projectId: "project-b", requiredExtensions: ["ext_pinned"], requiredExtensionVersions: { ext_pinned: "1.0.0" } });
    expect(template.requiredExtensionVersions).toEqual({ ext_pinned: "1.0.0" });
    expect(template.requiredExtensionDigests?.ext_pinned).toMatch(/^[a-f0-9]{64}$/);
    const multiProjectTemplate = await space.exportBlueprint("space", { projectIds: ["project-a", "project-b"], requiredExtensions: [] });
    expect(multiProjectTemplate.projects.map(project => project.id)).toEqual(["project-a", "project-b"]);
    await expect(space.exportBlueprint("space", { projectIds: ["project-a", "missing-project"] })).rejects.toThrow("project_not_found");
    await expect(space.exportBlueprint("space", { projectIds: ["project-a", "project-a"] })).rejects.toThrow("invalid_project_ids");
    await expect(space.exportBlueprint("space", { projectId: "project-b", requiredExtensions: ["ext_pinned"], requiredExtensionVersions: { ext_pinned: "3.0.0" } }))
      .rejects.toThrow("required_extension_release_unavailable");
    const unavailable = await space.fetch(new Request("http://space/blueprints/export", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "space", project_id: "project-b", required_extensions: ["ext_pinned"], required_extension_versions: { ext_pinned: "3.0.0" } }) }));
    expect(unavailable.status).toBe(422);
    expect(await unavailable.json()).toMatchObject({ error_code: "required_extension_release_unavailable" });
  });

  it("binds publisher identity to immutable releases and blocks a revoked publisher release", async () => {
    const storage = createDOStorage(), state = { storage }, secret = "publisher-test-secret";
    let space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const manifest = { id: "ext_publisher_lifecycle", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_publisher_lifecycle", version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "channel", id: "handler", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "telegram", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"] },
      ] } };
    const publisher = { publisherId: "pub_example", publisherKeyId: "a".repeat(64), publisherSignature: "signature", publisherPayloadSha256: "b".repeat(64) };
    const install = (overrides = {}) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND",
        gatekeeperCapabilities: ["channel.invoke"], artifactSha256: "c".repeat(64), ...publisher, ...overrides }) }));
    expect((await install()).status).toBe(201);
    const changedRelease = await install({ publisherSignature: "different-signature" });
    expect(changedRelease.status, await changedRelease.text()).toBe(409);
    const instances = storage.sql.exec("SELECT instance_id FROM extension_instances WHERE extension_id='ext_publisher_lifecycle'").toArray();
    expect(instances).toHaveLength(1);
    const instanceId = String(instances[0]?.instance_id);
    const lookup = () => space.fetch(new Request("http://space/workflow-installation?" + new URLSearchParams({ instance_id: instanceId, tenant_id: "tenant", space_id: "space", include_disabled: "1" })));
    expect(await (await lookup()).json()).toMatchObject({ release: { signatureValid: true, publisher: { id: "pub_example", keyId: "a".repeat(64), revoked: false } } });
    storage.sql.exec("UPDATE extension_releases SET publisher_key_id=NULL WHERE extension_id='ext_publisher_lifecycle' AND version='1.0.0'");
    expect(await (await lookup()).json()).toMatchObject({ release: { signatureValid: false, publisher: { id: "pub_example", keyId: null } } });
    storage.sql.exec("UPDATE extension_releases SET publisher_key_id=? WHERE extension_id='ext_publisher_lifecycle' AND version='1.0.0'", "a".repeat(64));
    const token = await mintInternalToken(secret, "tenant");
    const work = (action: "acquire" | "release", workId: string) => space.fetch(new Request("http://space/extension-runtime-work", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action, tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId, workId, workKind: "channel" }),
    }));
    expect((await work("acquire", "before-revoke")).status).toBe(200);
    const revokeRequest = (headers: HeadersInit = { "content-type": "application/json", "x-naelao-internal-token": token }) => space.fetch(new Request("http://space/extension-publisher-revoke", {
      method: "POST", headers, body: JSON.stringify({ tenantId: "tenant", spaceId: "space", keyId: "a".repeat(64), actorId: "owner" }),
    }));
    expect((await revokeRequest({ "content-type": "application/json" })).status).toBe(403);
    const revoke = await revokeRequest();
    expect(revoke.status).toBe(202);
    expect(await revoke.json()).toMatchObject({ revoked: true, changed: true, state: "draining", active_work_count: 1,
      disabled_installation_count: 1, new_work_denied: true, admitted_work_policy: "allowed_to_finish" });
    space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const notificationInbox = () => space.fetch(new Request("http://space/notifications?limit=20"));
    const firstInbox = await notificationInbox();
    expect(firstInbox.status).toBe(200);
    expect(await firstInbox.json()).toMatchObject({ count: 1, data: [expect.objectContaining({
      id: `extension-publisher-revoked:${"a".repeat(64)}`,
      space_id: "space",
      project_id: null,
      kind: "extension_publisher_revoked",
      title: "Extension publisher key revoked",
      body: expect.stringContaining("1 admitted operation was still draining"),
      severity: "critical",
      related_id: "a".repeat(64),
      recipient_user_id: null,
    })] });
    expect(await (await lookup()).json()).toMatchObject({ release: { signatureValid: false, publisher: { revoked: true } } });
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", instanceId).toArray()).toEqual([{ status: "disabled" }]);
    const reenable = await space.fetch(new Request("http://space/project-extension-lifecycle", { method: "PATCH",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId, action: "enable" }) }));
    expect(reenable.status).toBe(409);
    expect(await reenable.json()).toMatchObject({ error_code: "extension_publisher_key_revoked" });
    const afterRevoke = await work("acquire", "after-revoke");
    expect(afterRevoke.status).toBe(409);
    expect(await afterRevoke.json()).toMatchObject({ error_code: "extension_installation_inactive" });
    expect(await (await install()).json()).toMatchObject({ error: "extension_publisher_key_revoked" });
    expect(await (await work("release", "before-revoke")).json()).toMatchObject({ released: true, status: "released" });
    const installedView = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=owner&project_id=project-a&include_disabled=1"));
    expect(await installedView.json()).toMatchObject({ installations: [expect.objectContaining({ instance: expect.objectContaining({
      instance_id: instanceId, generation: 1, status: "disabled", publisher_key_id: "a".repeat(64), publisher_revoked_at: expect.any(String),
    }) })] });
    const channelView = await space.fetch(new Request("http://space/channel-installations?tenant_id=tenant&space_id=space&project_id=project-a&include_disabled=1"));
    expect(await channelView.json()).toMatchObject({ installations: [expect.objectContaining({ extension_id: "ext_publisher_lifecycle",
      status: "disabled", publisher_key_id: "a".repeat(64), publisher_revoked_at: expect.any(String) })] });
    const receiptRead = (spaceId: string, tokenValue = token) => space.fetch(new Request(`http://space/extension-publisher-revocation?${new URLSearchParams({
      tenant_id: "tenant", space_id: spaceId, key_id: "a".repeat(64),
    })}`, { headers: { "x-naelao-internal-token": tokenValue } }));
    expect((await receiptRead("space", await mintInternalToken(secret, "other-tenant"))).status).toBe(403);
    expect((await receiptRead("other-space")).status).toBe(404);
    const readback = await receiptRead("space");
    expect(readback.status).toBe(200);
    expect(await readback.json()).toMatchObject({ receipt: { tenant_id: "tenant", space_id: "space", key_id: "a".repeat(64),
      status: "drained", active_work_count: 0, revoked_by: "owner" } });
    const drained = await revokeRequest();
    expect(drained.status).toBe(200);
    expect(await drained.json()).toMatchObject({ changed: false, state: "drained", active_work_count: 0, revoked_release_count: 1,
      disabled_installation_count: 1 });
    expect(storage.sql.exec("SELECT status,active_work_count FROM extension_publisher_revocation_receipts WHERE key_id=?", "a".repeat(64)).toArray())
      .toEqual([{ status: "drained", active_work_count: 0 }]);
    expect((await (await notificationInbox()).json() as { count: number }).count).toBe(1);
    const rollback = await space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ extensionId: "ext_publisher_lifecycle", version: "1.0.0", installationId: instanceId, tenantId: "tenant", spaceId: "space", projectId: "project-a", expectedCurrentVersion: "1.0.0" }) }));
    expect(rollback.status).toBe(409);
  });

  it("requires an explicit acknowledgement before a scoped rollback expands permissions", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "release-expansion-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const bundleManifest = (version: string, capabilities: string[]) => ({ id: "ext_access_review", type: "extension", declaredPermissions: capabilities, capabilityRequirements: capabilities, gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_access_review", version, primitives: [{ schemaVersion: "1.0", kind: "channel", id: "handler", version, permissions: [], capabilityRequirements: [], lifecycle: {}, provider: "telegram", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"] }] } });
    const install = async (version: string, capabilities: string[], upgrade = false) => {
      const current = upgrade ? storage.sql.exec<{ generation: number; release_version: string; manifest_json: string }>(
        "SELECT i.generation,i.release_version,m.manifest_json FROM extension_instances i JOIN extension_installation_manifests m ON m.instance_id=i.instance_id WHERE i.extension_id='ext_access_review'").toArray()[0] : undefined;
      const expected = current ? { expectedCurrentGeneration: current.generation, expectedCurrentVersion: current.release_version,
        expectedCurrentManifestSha256: await digestExtensionManifest(validateExtensionManifest(JSON.parse(current.manifest_json))) } : {};
      return space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest: bundleManifest(version, capabilities), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: capabilities,
          artifactSha256: version === "2.0.0" ? "2".repeat(64) : version === "1.0.0" ? "1".repeat(64) : "3".repeat(64), upgrade, ...expected }) }));
    };
    const first = await install("1.0.0", ["channel.invoke"]);
    expect(first.status, await first.clone().text()).toBe(201);
    const instanceId = String(storage.sql.exec("SELECT instance_id FROM extension_instances WHERE extension_id='ext_access_review'").toArray()[0]?.instance_id);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", instanceId);
    expect((await install("2.0.0", ["channel.invoke", "repo.read"], true)).status).toBe(201);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", instanceId);
    expect((await install("3.0.0", ["channel.invoke"], true)).status).toBe(201);
    const result = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_access_review"));
    const installation = (await result.json() as { installations: Array<{ instance_id: string }> }).installations[0]!;
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", installation.instance_id);
    const rollback = (approved: boolean) => space.fetch(new Request("http://space/extension-releases/rollback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      extensionId: "ext_access_review", version: "2.0.0", installationId: installation.instance_id, tenantId: "tenant", spaceId: "space", projectId: "project-a",
      expectedCurrentVersion: "3.0.0", permissionExpansionApproved: approved,
    }) }));
    const denied = await rollback(false);
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error: "permission_expansion_approval_required", added_permissions: ["repo.read"], added_capabilities: ["repo.read"] });
    expect((await rollback(true)).status).toBe(200);
  });

  it("installs a project-bound code indexer only for the selected project and preserves scope through restart", async () => {
    const storage = createDOStorage(), state = { storage };
    let space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active')");
    const lsp = { id: "ext_lsp_indexer", type: "extension", declaredPermissions: ["repo.read", "facet.sqlite.read", "facet.sqlite.write"],
      capabilityRequirements: ["repo.read", "facet.sqlite.read", "facet.sqlite.write"], gadgets: [], daemons: [],
      commands: [{ name: "lsp", scriptPath: "./ext_lsp_indexer/command.ts" }] };
    const install = () => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: lsp, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: lsp.capabilityRequirements }) }));
    expect((await install()).status).toBe(201);
    const list = async (projectId: string) => space.fetch(new Request("http://space/container-installations?" + new URLSearchParams({
      tenant_id: "tenant", space_id: "space", user_id: "owner", project_id: projectId,
    })));
    const installed = await (await list("project-a")).json() as { installations: Array<{ instance: { scope: string; project_id: string | null } }> };
    expect(installed.installations).toEqual([expect.objectContaining({ instance: expect.objectContaining({ scope: "PROJECT_BOUND", project_id: "project-a" }) })]);
    expect((await install()).status).toBe(201);
    space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    expect(await (await list("project-b")).json()).toMatchObject({ installations: [] });
  });

  it("stores a composed versioned bundle and exposes its validated channel primitive to the runtime", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "test-platform-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const channel = { schemaVersion: "1.0", kind: "channel", id: "student_whatsapp", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
      provider: "whatsapp", connectionId: "student_channel", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"],
      knowledgeCollections: ["course_material"], session: { enabled: true, maxBytes: 2048, ttlDays: 30 } };
    const bundle = { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_trading_mentor", version: "1.0.0", primitives: [channel],
      connections: [{ id: "student_channel", provider: "whatsapp", purpose: "Receive student questions", required: true }],
      knowledge: [{ id: "course_material", purpose: "Answer questions from approved course materials", access: "owner_published_external" }] };
    const response = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: { id: "ext_trading_mentor", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"],
        gadgets: [], daemons: [], commands: [], bundle }, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["channel.invoke"] }) }));
    expect(response.status).toBe(201);
    const installation = await response.json() as { manifest: { bundle: { version: string } } };
    expect(installation.manifest.bundle.version).toBe("1.0.0");
    const listed = await space.fetch(new Request("http://space/channel-installations?tenant_id=tenant&space_id=space&project_id=project-a"));
    expect(await listed.json()).toMatchObject({ installations: [{ extension_id: "ext_trading_mentor",
      channels: [{ id: "student_whatsapp", provider: "whatsapp", handlerScript: "./handler.ts", connection_id: "student_channel" }],
      connections: [{ id: "student_channel", provider: "whatsapp", purpose: "Receive student questions", required: true }] }] });
  });

  it("persists owner-selected Project Knowledge access for a Space-shared channel and revokes it on uninstall", async () => {
    const storage = createDOStorage(), secret = "space-shared-project-knowledge-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=owner&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const bundle = { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_shared_mentor", version: "1.0.0",
      primitives: [{ schemaVersion: "1.0", kind: "channel", id: "student_whatsapp", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
        provider: "whatsapp", connectionId: "student_channel", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received"],
        outboundEvents: ["message.reply"], knowledgeCollections: ["course_material"] }],
      connections: [{ id: "student_channel", provider: "whatsapp", purpose: "Receive student questions", required: true }],
      knowledge: [{ id: "course_material", purpose: "Answer from approved course materials", access: "owner_published_external" }] };
    const installed = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: { id: "ext_shared_mentor", type: "extension", declaredPermissions: [], capabilityRequirements: ["channel.invoke"],
        gadgets: [], daemons: [], commands: [], bundle }, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED",
        gatekeeperCapabilities: ["channel.invoke"] }) }));
    expect(installed.status).toBe(201);
    const { installationId } = await installed.json() as { installationId: string };
    const token = await mintInternalToken(secret, "tenant");
    const list = () => space.fetch(new Request("http://space/extension-project-knowledge-grants?" + new URLSearchParams({
      tenant_id: "tenant", space_id: "space", project_id: "project-a",
    }), { headers: { "x-naelao-internal-token": token } }));
    const update = (expectedRevision: number, publicationIds: string[], publicationRevision = 4) => space.fetch(new Request("http://space/extension-project-knowledge-grants", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId: "project-a", instanceId: installationId,
        actorId: "owner", expectedRevision, publicationIds,
        publicationRevisions: Object.fromEntries(publicationIds.map(id => [id, publicationRevision])) }),
    }));
    expect(await (await list()).json()).toMatchObject({ installations: [{ instance_id: installationId, configured: false,
      declared_publication_ids: ["course_material"], granted_publication_ids: [], revision: 0 }] });
    expect((await update(0, ["secret_docs"])).status).toBe(400);
    expect((await update(0, ["course_material"])).status).toBe(200);
    expect(await (await list()).json()).toMatchObject({ installations: [{ configured: true, granted_publication_ids: ["course_material"],
      granted_publications: [{ id: "course_material", revision: 4 }], revision: 1 }] });
    expect((await update(0, [])).status).toBe(409);
    expect((await update(1, [])).status).toBe(200);
    expect(await (await list()).json()).toMatchObject({ installations: [{ configured: true, granted_publication_ids: [], revision: 2 }] });
    expect((await update(2, ["course_material"], 5)).status).toBe(200);
    expect(storage.sql.exec("SELECT publication_revision FROM extension_project_knowledge_grants WHERE instance_id=?", installationId).toArray())
      .toEqual([{ publication_revision: 5 }]);
    expect(storage.sql.exec("SELECT publication_revisions_json FROM extension_project_knowledge_events WHERE instance_id=? ORDER BY revision DESC LIMIT 1", installationId).toArray())
      .toEqual([{ publication_revisions_json: '{"course_material":5}' }]);
    expect(await (await list()).json()).toMatchObject({ installations: [{ grant_history: [
      { revision: 3, publication_ids: ["course_material"], publication_revisions: { course_material: 5 }, actor_id: "owner" },
      { revision: 2, publication_ids: [], publication_revisions: {}, actor_id: "owner" },
      { revision: 1, publication_ids: ["course_material"], publication_revisions: { course_material: 4 }, actor_id: "owner" },
    ] }] });
    const removal = await space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({
      instance_id: installationId, tenant_id: "tenant", space_id: "space",
    }), { method: "DELETE" }));
    expect(removal.status).toBe(200);
    expect(storage.sql.exec("SELECT revision,updated_by FROM extension_project_knowledge_policies WHERE instance_id=?", installationId).toArray())
      .toEqual([{ revision: 4, updated_by: "system:installation_removed" }]);
    expect(storage.sql.exec("SELECT publication_id FROM extension_project_knowledge_grants WHERE instance_id=?", installationId).toArray()).toEqual([]);
    expect(storage.sql.exec("SELECT publication_ids_json,actor_id FROM extension_project_knowledge_events WHERE instance_id=? ORDER BY revision DESC LIMIT 1", installationId).toArray())
      .toEqual([{ publication_ids_json: "[]", actor_id: "system:installation_removed" }]);
  });

  it("removes only the active project installation addressed by tenant, space, and project", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active')");
    const installedResponse = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["native-execution"] }) }));
    const installed = await installedResponse.json() as { installationId: string };
    const remove = (tenantId: string, projectId: string) => space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({
      instance_id: installed.installationId, tenant_id: tenantId, space_id: "space", project_id: projectId,
    }), { method: "DELETE" }));
    expect((await remove("tenant", "project-b")).status).toBe(404);
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installed.installationId).toArray()[0]?.status).toBe("active");
    expect(await (await remove("tenant", "project-a")).json()).toMatchObject({ removed: true, instance_id: installed.installationId });
    expect((await remove("tenant", "project-a")).status).toBe(404);
  });

  it("removes a Space-shared install at exact tenant and Space scope, revoking grants while retaining package data", async () => {
    const storage = createDOStorage(), space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    const response = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: ["native-execution"] }) }));
    const { installationId } = await response.json() as { installationId: string };
    const all = await space.fetch(new Request("http://space/extension-installations?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", extension_id: "__all__" })));
    expect(await all.json()).toMatchObject({ installations: [expect.objectContaining({ extension_id: "ext_runtime_ffmpeg", scope: "SPACE_SHARED" })] });
    storage.sql.exec("INSERT INTO extension_shared_filesystem_grants(instance_id,path,access,approved_by,approved_at) VALUES(?,?,?,?,?)", installationId, "/space/shared/docs", "READ", "owner", "2026-01-01");
    const remove = (tenantId: string, spaceId: string) => space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ instance_id: installationId, tenant_id: tenantId, space_id: spaceId }), { method: "DELETE" }));
    expect((await remove("other-tenant", "space")).status).toBe(404);
    expect((await remove("tenant", "other-space")).status).toBe(404);
    await expect((await remove("tenant", "space")).json()).resolves.toMatchObject({ removed: true });
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installationId).toArray()[0]?.status).toBe("removed");
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_shared_filesystem_grants WHERE instance_id=?", installationId).toArray()[0]?.count).toBe(0);
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM installed_extensions WHERE extension_id='ext_runtime_ffmpeg'").toArray()[0]?.count).toBe(1);
  });

  it("blocks removal of a Space-shared extension required by an installed Space Template", async () => {
    const storage = createDOStorage(), space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id="));
    const extensionId = "ext_template_required_probe";
    const shared = { id: extensionId, type: "extension", declaredPermissions: [], capabilityRequirements: ["space.shared.read"],
      gadgets: [{ id: "required_app", name: "Required app", viewportComponent: "./app.ts", scope: "SPACE_SHARED", gadgetTier: 3, defaultSchemaSql: "" }],
      daemons: [], commands: [] };
    const installedResponse = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: shared, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: shared.capabilityRequirements }) }));
    expect(installedResponse.status, await installedResponse.clone().text()).toBe(201);
    const { installationId } = await installedResponse.json() as { installationId: string };
    const blueprint = { ...structuredClone(PERSONAL_ASSISTANT_SPACE_TEMPLATE), id: "tpl_dependency_probe", requiredExtensions: [extensionId] };
    const activation = await space.fetch(new Request("http://space/blueprints/instantiate", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ blueprint, target_space_id: "space", activation_key: blueprint.id }) }));
    expect(activation.status, await activation.clone().text()).toBe(201);
    expect(storage.sql.exec("SELECT required_extensions_json FROM space_blueprint_installations WHERE space_id='space' AND blueprint_id=?", blueprint.id).toArray()[0]?.required_extensions_json).toBe(JSON.stringify([extensionId]));
    const remove = () => space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ instance_id: installationId, tenant_id: "tenant", space_id: "space" }), { method: "DELETE" }));
    const blocked = await remove();
    expect(blocked.status, await blocked.clone().text()).toBe(409);
    expect(await blocked.json()).toMatchObject({ error_code: "extension_required_by_space_template", blueprint_id: blueprint.id });
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installationId).toArray()[0]?.status).toBe("active");
  });

  it("pauses and resumes Space-shared extensions without discarding their data or grants", async () => {
    const storage = createDOStorage(), secret = "lifecycle-secret", space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id="));
    const shared = { id: "ext_shared_lifecycle", type: "extension", declaredPermissions: [], capabilityRequirements: ["space.shared.read"], gadgets: [
      { id: "shared_app", name: "Shared app", viewportComponent: "./app.ts", scope: "SPACE_SHARED", gadgetTier: 3, defaultSchemaSql: "" },
    ], daemons: [], commands: [], shared_filesystem: [{ path: "/space/shared/docs/", access: "READ" }] };
    const installed = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: shared, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: shared.capabilityRequirements }) }));
    const { installationId } = await installed.json() as { installationId: string };
    storage.sql.exec("INSERT INTO extension_shared_filesystem_grants(instance_id,path,access,approved_by,approved_at) VALUES(?,?,?,?,?)", installationId, "/space/shared/docs/", "READ", "owner", "2026-01-01");
    const token = await mintInternalToken(secret, "tenant");
    const update = (action: "disable" | "enable", spaceId = "space") => space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId, instanceId: installationId, action }) }));
    expect((await update("disable", "other-space")).status).toBe(404);
    expect(await (await update("disable")).json()).toMatchObject({ status: "disabled" });
    expect(await (await space.fetch(new Request("http://space/space-shared-extensions?tenant_id=tenant&space_id=space"))).json()).toMatchObject({ apps: [expect.objectContaining({ status: "disabled" })] });
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_shared_filesystem_grants WHERE instance_id=?", installationId).toArray()[0]?.count).toBe(1);
    expect(await (await update("enable")).json()).toMatchObject({ status: "active" });
    expect(await (await space.fetch(new Request("http://space/space-shared-extensions?tenant_id=tenant&space_id=space"))).json()).toMatchObject({ apps: [expect.objectContaining({ status: "active" })] });
    await update("disable");
    const removal = await space.fetch(new Request(`http://space/extension-installation?${new URLSearchParams({ instance_id: installationId, tenant_id: "tenant", space_id: "space" })}`, { method: "DELETE" }));
    expect(removal.status).toBe(200);
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installationId).toArray()[0]?.status).toBe("removed");
  });

  it("exposes the exact Space-shared extension service identity and preserves disable/removal revocation", async () => {
    const storage = createDOStorage(), secret = "service-identity-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const capability = "space.project_steward.read_summary";
    const manifest = { id: "ext_project_steward", type: "extension", declaredPermissions: [], capabilityRequirements: [capability],
      gadgets: [], daemons: [], commands: [] };
    const installed = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "naelao-platform", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: [capability] }) }));
    expect(installed.status).toBe(201);
    const { installationId } = await installed.json() as { installationId: string };
    const token = await mintInternalToken(secret, "tenant");
    const query = new URLSearchParams({ tenant_id: "tenant", space_id: "space", extension_id: manifest.id });
    const identity = () => space.fetch(new Request(`http://space/extension-service-identity?${query}`, { headers: { "x-naelao-internal-token": token } }));
    expect(await (await identity()).json()).toMatchObject({ installation_id: installationId, status: "active", generation: 1, capabilities: [capability] });
    const factsQuery = new URLSearchParams({ tenant_id: "tenant", space_id: "space", installation_id: installationId, generation: "1" });
    expect((await space.fetch(new Request(`http://space/project-steward-facts?${factsQuery}`))).status).toBe(200);
    await space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, action: "disable" }) }));
    expect(await (await identity()).json()).toMatchObject({ installation_id: installationId, status: "disabled" });
    expect((await space.fetch(new Request(`http://space/project-steward-facts?${factsQuery}`))).status).toBe(403);
    await space.fetch(new Request(`http://space/extension-installation?${new URLSearchParams({ instance_id: installationId, tenant_id: "tenant", space_id: "space" })}`, { method: "DELETE" }));
    expect(await (await identity()).json()).toMatchObject({ installation_id: installationId, status: "removed" });
  });

  it("serializes concurrent runtime admission with pause, replays lost lease responses, and drains after restart", async () => {
    const storage = createDOStorage(), secret = "runtime-work-lease-secret";
    let space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id="));
    const shared = { id: "ext_runtime_work", type: "extension", declaredPermissions: [], capabilityRequirements: ["space.shared.read"],
      gadgets: [{ id: "runtime_app", name: "Runtime app", viewportComponent: "./app.ts", scope: "SPACE_SHARED", gadgetTier: 3, defaultSchemaSql: "" }],
      daemons: [], commands: [] };
    const installed = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: shared, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: ["space.shared.read"] }) }));
    expect(installed.status, await installed.clone().text()).toBe(201);
    const { installationId } = await installed.json() as { installationId: string };
    const token = await mintInternalToken(secret, "tenant");
    const work = (action: "acquire" | "release" | "status", workId: string) => space.fetch(new Request("http://space/extension-runtime-work", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action, tenantId: "tenant", spaceId: "space", projectId: null, instanceId: installationId, workId, workKind: "gadget" }),
    }));

    const concurrent = await Promise.all([work("acquire", "work-a"), work("acquire", "work-b")]);
    expect(concurrent.map(response => response.status)).toEqual([200, 200]);
    expect(await (await work("acquire", "work-a")).json()).toMatchObject({ acquired: true, replayed: true });

    space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    expect(await (await work("status", "status-check")).json()).toMatchObject({ active_work_count: 2, drained: false });
    const paused = await space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, action: "disable", drainTimeoutMs: 0 }) }));
    expect(paused.status).toBe(202);
    expect(await paused.json()).toMatchObject({ status: "disabled", drained: false, active_work_count: 2 });
    expect((await work("acquire", "work-c")).status).toBe(409);
    expect(await (await work("release", "work-a")).json()).toMatchObject({ released: true, status: "released" });
    expect(await (await work("release", "work-a")).json()).toMatchObject({ released: true, status: "released" });
    expect(await (await work("status", "status-check")).json()).toMatchObject({ active_work_count: 1, drained: false });
    await work("release", "work-b");
    expect(await (await space.fetch(new Request("http://space/extension-runtime-work", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action: "status", tenantId: "tenant", spaceId: "space", projectId: null,
        instanceId: installationId, workId: "status-check", workKind: "gadget" }) }))).json()).toMatchObject({ active_work_count: 0, drained: true });
  });

  it("pauses project extensions at the project boundary and exposes them only in the admin lifecycle view", async () => {
    const storage = createDOStorage(), secret = "project-lifecycle-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active')");
    const installed = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["native-execution"] }) }));
    const { installationId } = await installed.json() as { installationId: string };
    const shared = { id: "ext_space_shared_lifecycle_view", type: "extension", declaredPermissions: [], capabilityRequirements: [], gadgets: [], daemons: [], commands: [] };
    await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: shared, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: [] }) }));
    const token = await mintInternalToken(secret, "tenant");
    const lifecycle = (projectId: string, action: "disable" | "enable") => space.fetch(new Request("http://space/project-extension-lifecycle", { method: "PATCH", headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", projectId, instanceId: installationId, action }) }));
    expect((await lifecycle("project-b", "disable")).status).toBe(404);
    expect(await (await lifecycle("project-a", "disable")).json()).toMatchObject({ status: "disabled" });
    const duplicateInstall = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["native-execution"] }) }));
    expect(duplicateInstall.status).toBe(201);
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installationId).toArray()).toEqual([{ status: "disabled" }]);
    const runtimeList = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    expect(await runtimeList.json()).toMatchObject({ installations: [] });
    const runtimeLookup = await space.fetch(new Request(`http://space/workflow-installation?instance_id=${installationId}&tenant_id=tenant&space_id=space`));
    expect(runtimeLookup.status).toBe(404);
    const cleanupLookup = await space.fetch(new Request(`http://space/workflow-installation?instance_id=${installationId}&tenant_id=tenant&space_id=space&include_disabled=1`));
    expect(await cleanupLookup.json()).toMatchObject({ instance: { status: "disabled", project_id: "project-a" } });
    const adminList = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=owner&project_id=project-a&include_disabled=1"));
    const listed = await adminList.json() as { installations: Array<{ instance: { instance_id: string; status: string } }> };
    expect(listed.installations).toHaveLength(1);
    expect(listed.installations[0]).toMatchObject({ instance: { instance_id: installationId, status: "disabled" } });
    expect(await (await lifecycle("project-a", "enable")).json()).toMatchObject({ status: "active" });
  });

  it("validates scope before mutation, keeps manifests immutable, and replays installs after restart", async () => {
    const storage = createDOStorage();
    const state = { storage };
    let space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project','space','Project','active')");
    const call = (body: unknown) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

    expect((await call({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", projectId: "spoof" })).status).toBe(400);
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM installed_extensions").toArray()[0]?.count).toBe(0);

    const body = { manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: ["native-execution"] };
    const first = await call(body);
    expect(first.status).toBe(201);
    const installed = await first.json() as { installationId: string };
    expect(installed.installationId).toBeTruthy();
    expect((await call(body)).status).toBe(201);

    expect((await call({ ...body, manifest: manifest("ffprobe") })).status).toBe(409);
    expect(storage.sql.exec("SELECT manifest_json FROM installed_extensions WHERE extension_id='ext_runtime_ffmpeg'").toArray()[0]?.manifest_json).toContain("ffmpeg");
    expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_instances").toArray()[0]?.count).toBe(1);

    space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    const list = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    expect(await list.json()).toMatchObject({ installations: [{ instance: { instance_id: installed.installationId, scope: "SPACE_SHARED" } }] });
  });

  it("seeds the D8 default caps for a new project installation, never overwrites an existing policy, and re-seeds after removal", async () => {
    const storage = createDOStorage(), secret = "install-default-budget-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const install = () => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["native-execution"] }) }));
    const budgetRow = (instanceId: string) => storage.sql.exec<{ max_run_credits: number; monthly_credits: number; revision: number;
      installation_generation: number; approved_by: string }>("SELECT max_run_credits,monthly_credits,revision,installation_generation,approved_by FROM extension_installation_budgets WHERE instance_id=?", instanceId).toArray()[0];
    const eventCount = (instanceId: string) => storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM extension_installation_budget_events WHERE instance_id=?", instanceId).toArray()[0]?.count;

    const first = await install();
    expect(first.status, await first.clone().text()).toBe(201);
    const { installationId } = await first.json() as { installationId: string };
    expect(budgetRow(installationId)).toEqual({ max_run_credits: 200, monthly_credits: 1000, revision: 1, installation_generation: 1,
      approved_by: "system:extension_install_default" });
    expect(eventCount(installationId)).toBe(1);

    // Stand-in for an owner-approved policy (the owner PUT needs a signed bundle release, which this manifest lacks).
    storage.sql.exec("UPDATE extension_installation_budgets SET max_run_credits=25,monthly_credits=250,revision=2,approved_by='owner',updated_by='owner' WHERE instance_id=?", installationId);

    // An install replay of the same active installation must not reseed or overwrite the owner's policy.
    expect((await install()).status).toBe(201);
    expect(budgetRow(installationId)).toMatchObject({ max_run_credits: 25, monthly_credits: 250, revision: 2 });
    expect(eventCount(installationId)).toBe(1);

    // Removal clears the policy; a reinstall is a new generation and gets the default again.
    const removed = await space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ tenant_id: "tenant",
      space_id: "space", project_id: "project-a", instance_id: installationId }), { method: "DELETE" }));
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(budgetRow(installationId)).toBeUndefined();
    const reinstalled = await install();
    expect(reinstalled.status, await reinstalled.clone().text()).toBe(201);
    expect(budgetRow(installationId)).toEqual({ max_run_credits: 200, monthly_credits: 1000, revision: 1, installation_generation: 2,
      approved_by: "system:extension_install_default" });
  });

  it("creates distinct named instances of the same project extension without sharing IDs", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project','space','Project','active')");
    const install = (instanceKey: string) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project", scope: "PROJECT_BOUND", instanceKey, gatekeeperCapabilities: ["native-execution"] }) }));
    const live = await install("trading_live");
    const paper = await install("trading_paper");
    expect(live.status).toBe(201); expect(paper.status).toBe(201);
    const liveId = (await live.json() as { installationId: string }).installationId;
    const paperId = (await paper.json() as { installationId: string }).installationId;
    expect(paperId).not.toBe(liveId);
    expect(storage.sql.exec("SELECT instance_key FROM extension_instances WHERE instance_id IN (?,?) ORDER BY instance_key", liveId, paperId).toArray()).toEqual([
      { instance_key: "trading_live" }, { instance_key: "trading_paper" },
    ]);
    expect((await install("../shared")).status).toBe(400);
  });

  it("attests active Canvas runtimes by project install and revokes their route on uninstall", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: "canvas-runtime-secret" } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const canvasManifest = (version: string, canvasId: string) => ({ id: "ext_canvas_runtime", type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_canvas_runtime", version, primitives: [
        { schemaVersion: "1.0", kind: "canvas", id: canvasId, version, permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./index.html", dynamicPage: false },
      ] } });
    const installedResponse = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: canvasManifest("1.0.0", "mentor_canvas"), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "a".repeat(64) }) }));
    expect(installedResponse.status).toBe(201);
    const installed = await installedResponse.json() as { installationId: string };
    const currentPin = storage.sql.exec<{ generation: number; release_version: string }>(
      "SELECT generation,release_version FROM extension_instances WHERE instance_id=?", installed.installationId).toArray()[0]!;
    const expectedPin = { expectedCurrentGeneration: currentPin.generation, expectedCurrentVersion: currentPin.release_version,
      expectedCurrentManifestSha256: await digestExtensionManifest(validateExtensionManifest(canvasManifest("1.0.0", "mentor_canvas"))) };
    const check = (appId: string) => space.fetch(new Request("http://space/project-extension-runtime?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a", app_id: appId })));
    const activeUpgrade = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: canvasManifest("2.0.0", "renamed_canvas"), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "b".repeat(64), upgrade: true, ...expectedPin }) }));
    expect(activeUpgrade.status).toBe(409);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", installed.installationId);
    const staleUpgrade = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: canvasManifest("2.0.0", "renamed_canvas"), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "b".repeat(64), upgrade: true,
        ...expectedPin, expectedCurrentGeneration: expectedPin.expectedCurrentGeneration + 1 }) }));
    expect(staleUpgrade.status).toBe(409);
    const staleManifest = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: canvasManifest("2.0.0", "renamed_canvas"), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "b".repeat(64), upgrade: true,
        ...expectedPin, expectedCurrentManifestSha256: "f".repeat(64) }) }));
    expect(staleManifest.status).toBe(409);
    const upgrade = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: canvasManifest("2.0.0", "renamed_canvas"), installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "b".repeat(64), upgrade: true, ...expectedPin }) }));
    expect(upgrade.status).toBe(201);
    expect(await (await check("mentor_canvas")).json()).toEqual({ managed: true, active: false, releaseValid: false, dependenciesResolved: false });
    expect(await (await check("renamed_canvas")).json()).toEqual({ managed: true, active: true, releaseValid: true, dependenciesResolved: true,
      releaseVersion: "2.0.0",
      installationId: "installation:tenant:ext_canvas_runtime:space:space:project:project-a:bound" });
    const removed = await space.fetch(new Request("http://space/extension-installation?" + new URLSearchParams({ instance_id: installed.installationId, tenant_id: "tenant", space_id: "space", project_id: "project-a" }), { method: "DELETE" }));
    expect(removed.status).toBe(200);
    expect(await (await check("mentor_canvas")).json()).toEqual({ managed: true, active: false, releaseValid: false, dependenciesResolved: false });
    expect(await (await check("renamed_canvas")).json()).toEqual({ managed: true, active: false, releaseValid: false, dependenciesResolved: false });
    expect(await (await space.fetch(new Request("http://space/project-extension-runtime?" + new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a", app_id: "not_a_canvas" })))).json())
      .toEqual({ managed: false, active: false, releaseValid: false, dependenciesResolved: false });
  });

  it("persists a reviewed Project update receipt in the install CAS and marks it active after activation", async () => {
    const storage = createDOStorage(), secret = "project-update-receipt-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const makeManifest = (version: string) => validateExtensionManifest({ id: "ext_project_receipt", type: "extension", declaredPermissions: [],
      capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_project_receipt", version, primitives: [
        { schemaVersion: "1.0", kind: "canvas", id: "dashboard", version, permissions: [], capabilityRequirements: [], lifecycle: {},
          layout: "CanvasMount", component: "./index.html", dynamicPage: false },
      ] },
    }, { gatekeeperCapabilities: ["extension.project_canvas"] });
    const current = makeManifest("1.0.0"), candidate = makeManifest("2.0.0");
    const publisher = { publisherId: "pub_project", publisherKeyId: "a".repeat(64), publisherSignature: "signed-release",
      publisherPayloadSha256: "b".repeat(64) };
    const currentArtifact = "c".repeat(64), candidateArtifact = "d".repeat(64);
    const install = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: current, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a",
        scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: currentArtifact, ...publisher }) }));
    expect(install.status, await install.clone().text()).toBe(201);
    const { installationId } = await install.json() as { installationId: string };
    const sourceGeneration = storage.sql.exec<{ generation: number }>("SELECT generation FROM extension_instances WHERE instance_id=?", installationId).toArray()[0]!.generation;
    const sourceManifestSha256 = await digestExtensionManifest(current);
    storage.sql.exec("UPDATE extension_instances SET status='disabled' WHERE instance_id=?", installationId);
    const claims = projectBoundExtensionUpdateClaims({ tenantId: "tenant", spaceId: "space", projectId: "project-a", actorId: "owner",
      installationId, extensionId: "ext_project_receipt", installationGeneration: sourceGeneration, fromVersion: "1.0.0", toVersion: "2.0.0",
      sourceManifestSha256, candidateManifestSha256: await digestExtensionManifest(candidate), sourceArtifactSha256: currentArtifact,
      artifactSha256: candidateArtifact, publisherId: publisher.publisherId, publisherKeyId: publisher.publisherKeyId,
      expiresAt: Date.now() + 60_000, requestId: "123e4567-e89b-12d3-a456-426614174000" });
    const signature = await signHmac(JSON.stringify(claims), secret);
    const updateBody = { manifest: candidate, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a",
        scope: "PROJECT_BOUND", gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: candidateArtifact, ...publisher,
        upgrade: true, deferActivation: true, expectedCurrentGeneration: sourceGeneration, expectedCurrentVersion: "1.0.0",
        expectedCurrentManifestSha256: sourceManifestSha256, projectUpdateReview: { claims, signature } };
    const tampered = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...updateBody, projectUpdateReview: { claims, signature: "0".repeat(64) } }) }));
    expect(tampered.status).toBe(409);
    expect(storage.sql.exec("SELECT request_id FROM project_extension_update_receipts").toArray()).toHaveLength(0);
    const update = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(updateBody) }));
    expect(update.status, await update.clone().text()).toBe(201);
    const receipt = storage.sql.exec<{ status: string; project_id: string; source_generation: number; applied_generation: number;
      source_artifact_sha256: string; artifact_sha256: string; publisher_key_id: string }>(
      "SELECT status,project_id,source_generation,applied_generation,source_artifact_sha256,artifact_sha256,publisher_key_id FROM project_extension_update_receipts WHERE request_id=?",
      claims.requestId).toArray()[0];
    expect(receipt).toEqual({ status: "staged", project_id: "project-a", source_generation: sourceGeneration, applied_generation: sourceGeneration + 1,
      source_artifact_sha256: currentArtifact, artifact_sha256: candidateArtifact, publisher_key_id: publisher.publisherKeyId });

    const expiredClaims = { ...claims, expiresAt: Date.now() - 1 };
    const recovered = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...updateBody, projectUpdateReview: { claims: expiredClaims,
        signature: await signHmac(JSON.stringify(expiredClaims), secret) }, projectUpdateRecoveryRequestId: claims.requestId }) }));
    expect(recovered.status, await recovered.clone().text()).toBe(201);
    expect(storage.sql.exec("SELECT status,applied_generation FROM project_extension_update_receipts WHERE request_id=?", claims.requestId).toArray())
      .toEqual([{ status: "staged", applied_generation: sourceGeneration + 1 }]);

    const activated = await space.fetch(new Request("http://space/extension-installation/activate", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": await mintInternalToken(secret, "tenant") },
      body: JSON.stringify({ installationId, extensionId: "ext_project_receipt", version: "2.0.0", artifactSha256: candidateArtifact,
        tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND", projectUpdateRequestId: claims.requestId }) }));
    expect(activated.status, await activated.clone().text()).toBe(200);
    expect(storage.sql.exec("SELECT status FROM project_extension_update_receipts WHERE request_id=?", claims.requestId).toArray())
      .toEqual([{ status: "active" }]);
    const receiptQuery = new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a",
      instance_id: installationId, request_id: claims.requestId });
    const receiptResponse = await space.fetch(new Request(`http://space/project-extension-update-receipt?${receiptQuery}`, {
      headers: { "x-naelao-internal-token": await mintInternalToken(secret, "tenant") },
    }));
    expect(receiptResponse.status).toBe(200);
    expect(await receiptResponse.json()).toMatchObject({ receipt: { status: "active", actor_id: "owner", source_generation: sourceGeneration,
      applied_generation: sourceGeneration + 1, publisher_key_id: publisher.publisherKeyId } });
    const wrongProjectReceipt = await space.fetch(new Request(`http://space/project-extension-update-receipt?${new URLSearchParams({
      tenant_id: "tenant", space_id: "space", project_id: "project-b", instance_id: installationId, request_id: claims.requestId })}`,
      { headers: { "x-naelao-internal-token": await mintInternalToken(secret, "tenant") } }));
    expect(wrongProjectReceipt.status).toBe(404);
  });

  it("keeps a composed Canvas bundle unavailable until its host initialization is confirmed", async () => {
    const storage = createDOStorage();
    const secret = "staged-canvas-runtime-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active')");
    const manifest = { id: "ext_staged_canvas", type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_staged_canvas", version: "1.0.0", primitives: [
        { schemaVersion: "1.0", kind: "canvas", id: "canvas", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./index.html", dynamicPage: false },
      ] } };
    const artifactSha256 = "d".repeat(64);
    const install = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", projectId: "project-a", scope: "PROJECT_BOUND",
        gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256, deferActivation: true }) }));
    expect(install.status).toBe(201);
    const { installationId } = await install.json() as { installationId: string };
    const visible = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_staged_canvas"));
    expect(await visible.json()).toMatchObject({ installations: [{ status: "staging", project_id: "project-a" }] });
    const appRoute = () => space.fetch(new Request(`http://space/project-extension-runtime?${new URLSearchParams({ tenant_id: "tenant", space_id: "space", project_id: "project-a", app_id: "canvas" })}`));
    expect(await (await appRoute()).json()).toEqual({ managed: true, active: false, releaseValid: false, dependenciesResolved: false });

    const token = await mintInternalToken(secret, "tenant");
    const activate = (overrides: Record<string, unknown> = {}, authToken = token) => space.fetch(new Request("http://space/extension-installation/activate", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": authToken },
      body: JSON.stringify({ installationId, extensionId: "ext_staged_canvas", version: "1.0.0", artifactSha256, tenantId: "tenant", spaceId: "space", scope: "PROJECT_BOUND", projectId: "project-a", ...overrides }),
    }));
    expect((await activate({}, "wrong-token")).status).toBe(403);
    expect((await activate({ projectId: "project-b" })).status).toBe(409);
    const abort = (projectId = "project-a") => space.fetch(new Request("http://space/extension-installation/abort", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId, tenantId: "tenant", spaceId: "space", scope: "PROJECT_BOUND", projectId }),
    }));
    await expect((await abort("project-b")).json()).resolves.toMatchObject({ aborted: false });
    expect(storage.sql.exec("SELECT status FROM extension_instances WHERE instance_id=?", installationId).toArray()[0]?.status).toBe("staging");
    expect((await activate()).status).toBe(200);
    expect(await (await appRoute()).json()).toEqual({ managed: true, active: true, releaseValid: true, dependenciesResolved: true,
      releaseVersion: "1.0.0",
      installationId: "installation:tenant:ext_staged_canvas:space:space:project:project-a:bound" });
    expect((await activate()).status).toBe(200); // idempotent host retry
    expect(await (await abort()).json()).toMatchObject({ aborted: false });
  });

  it("stages and activates an exact-user SPACE_USER package installation", async () => {
    const storage = createDOStorage(), secret = "user-scoped-extension-activation-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const manifest = validateExtensionManifest({ id: "ext_personal_notes", type: "extension", declaredPermissions: [],
      capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [], bundle: {
        schemaVersion: "1.0", kind: "extension_bundle", id: "ext_personal_notes", version: "1.0.0", primitives: [
          { schemaVersion: "1.0", kind: "canvas", id: "notes_canvas", version: "1.0.0", permissions: [], capabilityRequirements: [],
            lifecycle: {}, component: "./notes.html", layout: "CanvasMount", dynamicPage: false },
          { schemaVersion: "1.0", kind: "gadget", id: "personal_notes", version: "1.0.0", scope: "SPACE_USER", permissions: [],
            capabilityRequirements: [], lifecycle: {}, schemaSql: "CREATE TABLE notes(id TEXT PRIMARY KEY)" },
        ],
      },
    }, { gatekeeperCapabilities: ["extension.project_canvas"] });
    const artifactSha256 = "c".repeat(64), publisher = { publisherId: "pub_notes", publisherKeyId: "a".repeat(64),
      publisherSignature: "publisher-signature", publisherPayloadSha256: "b".repeat(64) };
    const install = (scope: "SPACE_SHARED" | "SPACE_USER", userId?: string) => space.fetch(new Request("http://space/extensions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ manifest, installedBy: userId ?? "owner",
        tenantId: "tenant", spaceId: "space", scope, ...(userId ? { userId } : {}), gatekeeperCapabilities: ["extension.project_canvas"],
        artifactSha256, ...publisher, deferActivation: scope === "SPACE_USER" }),
    }));
    expect((await install("SPACE_SHARED")).status).toBe(201);
    const staged = await install("SPACE_USER", "user-a");
    expect(staged.status, await staged.clone().text()).toBe(201);
    const { installationId } = await staged.json() as { installationId: string };
    const token = await mintInternalToken(secret, "tenant");
    const activate = (userId: string) => space.fetch(new Request("http://space/extension-installation/activate", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId, extensionId: manifest.id, version: "1.0.0", artifactSha256,
        tenantId: "tenant", spaceId: "space", scope: "SPACE_USER", userId }),
    }));
    const abortWrongUser = await space.fetch(new Request("http://space/extension-installation/abort", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId, tenantId: "tenant", spaceId: "space", scope: "SPACE_USER", userId: "user-b" }) }));
    expect(await abortWrongUser.json()).toMatchObject({ aborted: false });
    expect((await activate("user-b")).status).toBe(409);
    expect(storage.sql.exec("SELECT status,user_id FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ status: "staging", user_id: "user-a" }]);
    expect((await activate("user-a")).status).toBe(200);
    expect((await activate("user-a")).status).toBe(200);
    expect(storage.sql.exec("SELECT status,user_id,scope FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ status: "active", user_id: "user-a", scope: "SPACE_USER" }]);
    const ownerRuntime = await space.fetch(new Request("http://space/space-shared-extension-runtime?" + new URLSearchParams({
      tenant_id: "tenant", space_id: "space", app_id: "personal_notes",
    })));
    expect(await ownerRuntime.json()).toMatchObject({ managed: true, active: true, releaseValid: true,
      installationId: "installation:tenant:ext_personal_notes:space:space", releaseVersion: "1.0.0" });
  });

  it("stages and activates a signed Space-shared package without accepting a project scope", async () => {
    const storage = createDOStorage(), secret = "shared-package-activation-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const artifactSha256 = "e".repeat(64);
    const businessAction = { schemaVersion: 1, id: "receiveStock", name: "Receive stock", description: "Record a stock delivery.",
      operation: "inventory.receiveStock.v1", installationScope: "SPACE_SHARED", dataScope: "SPACE_SHARED", table: "inventory", idColumn: "id",
      quantityColumn: "quantity", versionColumn: "version", permission: "inventory.stock.receive", roles: ["owner", "admin"],
      effects: "transactional_write", idempotency: "required", approval: "none",
      inputSchema: RECEIVE_STOCK_INPUT_SCHEMA, outputSchema: RECEIVE_STOCK_OUTPUT_SCHEMA };
    const manifest = { id: "ext_shared_package", type: "extension", declaredPermissions: ["assistant.phone.read", "assistant.phone.simulate"], capabilityRequirements: ["extension.project_canvas", "assistant.phone.read", "assistant.phone.simulate", "extension.gadget.business_action"],
      gadgets: [], daemons: [], commands: [], bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_shared_package", version: "1.0.0",
        primitives: [{ schemaVersion: "1.0", kind: "canvas", id: "dashboard", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
          component: "./dashboard.html", layout: "CanvasMount", dynamicPage: false },
          { schemaVersion: "1.0", kind: "gadget", id: "inventory", version: "1.0.0", scope: "SPACE_SHARED", permissions: [
            { scope: "SPACE_SHARED", actions: ["write"], resource: "inventory.stock.receive" }], capabilityRequirements: ["extension.gadget.business_action"], lifecycle: {},
            schemaSql: "CREATE TABLE inventory(id TEXT PRIMARY KEY, quantity INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1)", businessActions: [businessAction] },
          { schemaVersion: "1.0", kind: "channel", id: "phone", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {},
            provider: "phone", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received", "call.received", "call.digits"],
            outboundEvents: ["message.reply", "voice.reply"] }] } };
    const install = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED",
        gatekeeperCapabilities: ["extension.project_canvas", "assistant.phone.read", "assistant.phone.simulate", "extension.gadget.business_action"], artifactSha256, publisherId: "pub_example", publisherKeyId: "a".repeat(64),
        publisherSignature: "publisher-signature", publisherPayloadSha256: "b".repeat(64), deferActivation: true }) }));
    expect(install.status, JSON.stringify(await install.clone().json())).toBe(201);
    const { installationId, release } = await install.json() as { installationId: string; release: { hostSignature: string } };
    const catalog = await space.fetch(new Request("http://space/extension-package-catalog"));
    expect(await catalog.json()).toMatchObject({ releases: [{ extension_id: "ext_shared_package", version: "1.0.0",
      manifest_sha256: await digestExtensionManifest(validateExtensionManifest(manifest)), has_canvas: true,
      permissions: ["assistant.phone.read", "assistant.phone.simulate"], capabilities: ["assistant.phone.read", "assistant.phone.simulate", "extension.gadget.business_action", "extension.project_canvas"],
      features: [{ kind: "canvas", id: "dashboard" }, { kind: "gadget", id: "inventory" }, { kind: "channel", id: "phone" }],
      name: "dashboard", publisher: { id: "pub_example", key_id: "a".repeat(64) } }] });
    const packageRelease = await space.fetch(new Request("http://space/extension-package-release?extension_id=ext_shared_package&version=1.0.0"));
    expect(await packageRelease.json()).toMatchObject({ release: { extension_id: "ext_shared_package", version: "1.0.0",
      manifest, manifest_json: expect.stringContaining('"provider":"phone"'), artifact_sha256: artifactSha256,
      publisher: { id: "pub_example", key_id: "a".repeat(64) } } });

    const token = await mintInternalToken(secret, "tenant");
    const activate = (body: Record<string, unknown>) => space.fetch(new Request("http://space/extension-installation/activate", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId, extensionId: "ext_shared_package", version: "1.0.0", artifactSha256,
        tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", ...body }),
    }));
    expect((await activate({ artifactSha256: "f".repeat(64) })).status).toBe(409);
    const staged = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_shared_package&include_manifest=1"));
    expect(await staged.json()).toMatchObject({ installations: [{ status: "staging", scope: "SPACE_SHARED", project_id: null,
      manifest: { bundle: { version: "1.0.0" } } }] });
    expect((await activate({})).status).toBe(200);
    expect((await activate({})).status).toBe(200);
    expect(await space.fetch(new Request("http://space/space-shared-extensions?tenant_id=tenant&space_id=space"))
      .then(response => response.json())).toMatchObject({ apps: [{ app_id: "dashboard", extension_id: "ext_shared_package", status: "active", release_version: "1.0.0",
        business_action_apps: ["inventory"] }] });
    const runtime = () => space.fetch(new Request("http://space/space-shared-extension-runtime?tenant_id=tenant&space_id=space&app_id=dashboard"));
    expect(await runtime().then(response => response.json())).toMatchObject({ managed: true, active: true, releaseValid: true,
      publisherKeyId: "a".repeat(64), publisherId: "pub_example", releaseVersion: "1.0.0",
      installationId, extensionId: "ext_shared_package", phoneChannel: true,
      phoneDashboardAllowed: true, phoneSimulationAllowed: true });
    storage.sql.exec("UPDATE extension_releases SET publisher_revoked_at='revoked' WHERE extension_id='ext_shared_package' AND version='1.0.0'");
    expect(await space.fetch(new Request("http://space/space-shared-extensions?tenant_id=tenant&space_id=space"))
      .then(response => response.json())).toMatchObject({ apps: [{ app_id: "dashboard", publisher_key_id: "a".repeat(64), publisher_revoked_at: "revoked" }] });
    expect(await runtime().then(response => response.json())).toMatchObject({ managed: true, active: false, releaseValid: false });
    const abort = await space.fetch(new Request("http://space/extension-installation/abort", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ installationId, tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED" }) }));
    expect(await abort.json()).toMatchObject({ aborted: false });
    expect(release.hostSignature).toMatch(/^[a-f0-9]{64}$/);
  });

  it("applies only paused version-compatible Canvas and channel-code updates atomically and replays the durable receipt", async () => {
    const storage = createDOStorage(), secret = "space-shared-update-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const token = await mintInternalToken(secret, "tenant"), publisherKeyId = "d".repeat(64);
    const firstMigration = { version: 1, description: "create records", up: "CREATE TABLE records(id TEXT PRIMARY KEY);" };
    const secondMigration = { version: 2, description: "add status", up: "ALTER TABLE records ADD COLUMN status TEXT DEFAULT 'open';" };
    const canvasManifest = (version: string) => validateExtensionManifest({ id: "ext_static_canvas", type: "extension", declaredPermissions: [],
      capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_static_canvas", version, primitives: [
        { schemaVersion: "1.0", kind: "canvas", id: "dashboard", version, permissions: [], capabilityRequirements: [], lifecycle: {},
          component: "./dashboard.html", layout: "CanvasMount", dynamicPage: false },
        { schemaVersion: "1.0", kind: "channel", id: "phone_handler", version, permissions: [], capabilityRequirements: [], lifecycle: {},
          provider: "phone", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received", "call.received", "call.digits"], outboundEvents: ["message.reply", "voice.reply"] },
        { schemaVersion: "1.0", kind: "gadget", id: "records", version, permissions: [], capabilityRequirements: [], lifecycle: {},
          scope: "SPACE_SHARED", schemaSql: "CREATE TABLE records(id TEXT PRIMARY KEY);", migrations: version === "1.0.0" ? [firstMigration] : [firstMigration, secondMigration] },
      ] } }, { gatekeeperCapabilities: ["extension.project_canvas"] });
    const currentManifest = canvasManifest("1.0.0"), candidateManifest = canvasManifest("1.2.0");
    const install = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: currentManifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED",
        gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "a".repeat(64), publisherId: "pub_example", publisherKeyId,
        publisherSignature: "signed-current-release", publisherPayloadSha256: "b".repeat(64) }) }));
    expect(install.status, await install.clone().text()).toBe(201);
    const { installationId } = await install.json() as { installationId: string };
    const importCandidate = await space.fetch(new Request("http://space/extension-package-release/import", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", importedBy: "owner", extensionId: candidateManifest.id,
        version: "1.2.0", manifestJson: JSON.stringify(candidateManifest), artifactSha256: "c".repeat(64), publisherId: "pub_example",
        publisherKeyId, publisherSignature: "signed-candidate-release", publisherPayloadSha256: "e".repeat(64) }) }));
    expect(importCandidate.status).toBe(201);
    const limitedReleases = await space.fetch(new Request("http://space/extension-releases?extension_id=ext_static_canvas&limit=1"));
    expect((await limitedReleases.json() as { releases: unknown[] }).releases).toHaveLength(1);
    expect((await space.fetch(new Request("http://space/extension-releases?extension_id=ext_static_canvas&limit=0"))).status).toBe(400);
    const acquireLease = () => space.fetch(new Request("http://space/extension-runtime-work", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action: "acquire", tenantId: "tenant", spaceId: "space", projectId: null,
        instanceId: installationId, workId: "canvas-in-flight", workKind: "gadget" }) }));
    expect((await acquireLease()).status).toBe(200);
    const paused = await space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, action: "disable" }) }));
    expect(paused.status).toBe(202);
    expect(await paused.json()).toMatchObject({ status: "disabled", drained: false, active_work_count: 1 });

    const claims = { version: 2, purpose: "space_shared_extension_update", tenantId: "tenant", spaceId: "space", actorId: "owner",
      installationId, extensionId: candidateManifest.id, fromVersion: "1.0.0", toVersion: "1.2.0",
      sourceManifestSha256: await digestExtensionManifest(currentManifest), candidateManifestSha256: await digestExtensionManifest(candidateManifest),
      sourceArtifactSha256: "a".repeat(64), artifactSha256: "c".repeat(64),
      publisherId: "pub_example", publisherKeyId, authorityExpansion: { permissions: [], capabilities: [] }, schemaMigrationsRetained: [],
      dependencyExpansion: [], dependencyClosure: [],
      expiresAt: Date.now() + 60_000, requestId: "0ab3a7cc-4f8d-4a6b-8f9f-6a5f86b458ed" };
    const claimsPayload = JSON.stringify(claims);
    const reviewToken = `${btoa(claimsPayload).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")}.${await signHmac(claimsPayload, secret)}`;
    const apply = () => space.fetch(new Request("http://space/space-shared-extension-update", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", actorId: "owner", claims, reviewToken,
        confirmAuthorityExpansion: false, confirmSchemaMigrationsRetained: false, confirmDependencyExpansion: false }) }));
    const blockedByWork = await apply();
    expect(blockedByWork.status).toBe(409);
    expect(await blockedByWork.json()).toMatchObject({ error_code: "extension_runtime_work_not_drained" });
    await space.fetch(new Request("http://space/extension-runtime-work", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ action: "release", tenantId: "tenant", spaceId: "space", projectId: null,
        instanceId: installationId, workId: "canvas-in-flight", workKind: "gadget" }) }));
    const first = await apply();
    expect(first.status, await first.clone().text()).toBe(200);
    const firstBody = await first.json() as { receipt: { request_id: string; created_at: string }; replayed: boolean };
    expect(firstBody).toMatchObject({ replayed: false, receipt: { request_id: claims.requestId } });
    expect(storage.sql.exec<{ release_version: string; status: string }>("SELECT release_version,status FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.2.0", status: "disabled" }]);
    const replay = await apply();
    expect(await replay.json()).toMatchObject({ updated: true, replayed: true, receipt: { request_id: claims.requestId, created_at: firstBody.receipt.created_at } });
    expect(storage.sql.exec("SELECT request_id FROM space_shared_extension_update_receipts WHERE installation_id=?", installationId).toArray())
      .toEqual([{ request_id: claims.requestId }]);
    const history = await space.fetch(new Request("http://space/space-shared-extension-updates?tenant_id=tenant&space_id=space", {
      headers: { "x-naelao-internal-token": token },
    }));
    expect(await history.json()).toMatchObject({ receipts: [{ request_id: claims.requestId, installation_id: installationId,
      from_version: "1.0.0", to_version: "1.2.0", actor_id: "owner" }] });
    const receiptLookup = await space.fetch(new Request(`http://space/space-shared-extension-update-receipt?${new URLSearchParams({
      tenant_id: "tenant", space_id: "space", request_id: claims.requestId,
    })}`, { headers: { "x-naelao-internal-token": token } }));
    expect(await receiptLookup.json()).toMatchObject({ receipt: { request_id: claims.requestId, installation_id: installationId } });
    const unauthenticatedHistory = await space.fetch(new Request("http://space/space-shared-extension-updates?tenant_id=tenant&space_id=space"));
    expect(unauthenticatedHistory.status).toBe(403);

    const rollbackClaims = { ...claims, fromVersion: "1.2.0", toVersion: "1.0.0",
      sourceManifestSha256: await digestExtensionManifest(candidateManifest), candidateManifestSha256: await digestExtensionManifest(currentManifest),
      sourceArtifactSha256: "c".repeat(64), artifactSha256: "a".repeat(64),
      schemaMigrationsRetained: [{ id: "records", source: "bundle" as const, migrations: [{ version: 2, description: "add status" }] }],
      expiresAt: Date.now() + 60_000, requestId: "43f83d14-14df-4c9a-a0a5-07ccf87a5d82" };
    const rollbackPayload = JSON.stringify(rollbackClaims);
    const rollbackToken = btoa(rollbackPayload).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")
      + "." + await signHmac(rollbackPayload, secret);
    const rollback = await space.fetch(new Request("http://space/space-shared-extension-update", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", actorId: "owner", claims: rollbackClaims, reviewToken: rollbackToken,
        confirmAuthorityExpansion: false, confirmSchemaMigrationsRetained: true, confirmDependencyExpansion: false }) }));
    expect(rollback.status, await rollback.clone().text()).toBe(200);
    expect(await rollback.json()).toMatchObject({ updated: true, replayed: false, receipt: { from_version: "1.2.0", to_version: "1.0.0",
      schema_migrations_retained: [{ id: "records", source: "bundle", migrations: [{ version: 2, description: "add status" }] }] } });
    expect(storage.sql.exec<{ release_version: string; status: string }>("SELECT release_version,status FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.0.0", status: "disabled" }]);
  });

  it("requires owner confirmation and atomically records one exact authority expansion under concurrent reviews", async () => {
    const storage = createDOStorage(), secret = "space-shared-authority-expansion-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    const token = await mintInternalToken(secret, "tenant"), publisherKeyId = "f".repeat(64);
    const manifestFor = (version: string, expanded = false) => validateExtensionManifest({ id: "ext_static_canvas", type: "extension",
      declaredPermissions: expanded ? ["assistant.phone.simulate"] : [],
      capabilityRequirements: expanded ? ["extension.project_canvas", "assistant.phone.simulate"] : ["extension.project_canvas"],
      gadgets: [], daemons: [], commands: [], bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_static_canvas", version,
        primitives: [
          { schemaVersion: "1.0", kind: "canvas", id: "dashboard", version, permissions: [], capabilityRequirements: [], lifecycle: {},
            component: "./dashboard.html", layout: "CanvasMount", dynamicPage: false },
          { schemaVersion: "1.0", kind: "channel", id: "phone_handler", version, permissions: [], capabilityRequirements: [], lifecycle: {},
            provider: "phone", handlerScript: "./handler.ts", context: "channel_only", inboundEvents: ["message.received", "call.received", "call.digits"], outboundEvents: ["message.reply", "voice.reply"] },
        ] } }, { gatekeeperCapabilities: ["extension.project_canvas", "assistant.phone.simulate"] });
    const currentManifest = manifestFor("1.0.0"), candidateManifest = manifestFor("1.2.0", true);
    const install = await space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: currentManifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED",
        gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256: "a".repeat(64), publisherId: "pub_example", publisherKeyId,
        publisherSignature: "signed-current-release", publisherPayloadSha256: "b".repeat(64) }) }));
    expect(install.status, await install.clone().text()).toBe(201);
    const { installationId } = await install.json() as { installationId: string };
    const imported = await space.fetch(new Request("http://space/extension-package-release/import", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", importedBy: "owner", extensionId: candidateManifest.id,
        version: "1.2.0", manifestJson: JSON.stringify(candidateManifest), artifactSha256: "c".repeat(64), publisherId: "pub_example",
        publisherKeyId, publisherSignature: "signed-candidate-release", publisherPayloadSha256: "e".repeat(64) }) }));
    expect(imported.status, await imported.clone().text()).toBe(201);
    const paused = await space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, action: "disable" }) }));
    expect(paused.status).toBe(200);

    const makeClaims = async (requestId: string) => ({ version: 2, purpose: "space_shared_extension_update", tenantId: "tenant", spaceId: "space",
      actorId: "owner", installationId, extensionId: currentManifest.id, fromVersion: "1.0.0", toVersion: "1.2.0",
      sourceManifestSha256: await digestExtensionManifest(currentManifest), candidateManifestSha256: await digestExtensionManifest(candidateManifest),
      sourceArtifactSha256: "a".repeat(64), artifactSha256: "c".repeat(64), publisherId: "pub_example", publisherKeyId,
      authorityExpansion: { permissions: ["assistant.phone.simulate"], capabilities: ["assistant.phone.simulate"] },
      schemaMigrationsRetained: [],
      dependencyExpansion: [], dependencyClosure: [],
      expiresAt: Date.now() + 60_000, requestId });
    const apply = async (requestId: string, confirmAuthorityExpansion: boolean) => {
      const claims = await makeClaims(requestId), payload = JSON.stringify(claims);
      const reviewToken = `${btoa(payload).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")}.${await signHmac(payload, secret)}`;
      return space.fetch(new Request("http://space/space-shared-extension-update", { method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
        body: JSON.stringify({ tenantId: "tenant", spaceId: "space", actorId: "owner", claims, reviewToken, confirmAuthorityExpansion,
          confirmSchemaMigrationsRetained: false, confirmDependencyExpansion: false }) }));
    };
    const declined = await apply("0ab3a7cc-4f8d-4a6b-8f9f-6a5f86b458ed", false);
    expect(declined.status).toBe(409);
    expect(storage.sql.exec<{ release_version: string }>("SELECT release_version FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.0.0" }]);

    const firstId = "43f83d14-14df-4c9a-a0a5-07ccf87a5d82", secondId = "ebc58e0e-6b3c-49a5-b451-09ac1e4a0b2e";
    const results = await Promise.all([apply(firstId, true), apply(secondId, true)]);
    const winnerIndex = results.findIndex(result => result.status === 200);
    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    const winningRequestId = winnerIndex === 0 ? firstId : secondId;
    const statuses = results.map(result => result.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(storage.sql.exec<{ release_version: string; status: string }>("SELECT release_version,status FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.2.0", status: "disabled" }]);
    expect(storage.sql.exec<{ request_id: string; authority_expansion_json: string }>(
      "SELECT request_id,authority_expansion_json FROM space_shared_extension_update_receipts WHERE installation_id=?", installationId).toArray())
      .toEqual([{ request_id: winningRequestId, authority_expansion_json: JSON.stringify({ permissions: ["assistant.phone.simulate"], capabilities: ["assistant.phone.simulate"] }) }]);
    const history = await space.fetch(new Request("http://space/space-shared-extension-updates?tenant_id=tenant&space_id=space", {
      headers: { "x-naelao-internal-token": token },
    }));
    expect(await history.json()).toMatchObject({ receipts: [{ request_id: winningRequestId, authority_expansion: {
      permissions: ["assistant.phone.simulate"], capabilities: ["assistant.phone.simulate"],
    } }] });
  });

  it("rechecks the exact active Space dependency closure inside the update receipt transaction", async () => {
    const storage = createDOStorage(), secret = "space-shared-dependency-expansion-secret", publisherKeyId = "f".repeat(64);
    const activePublisherDb = { prepare: (sql: string) => ({ bind: (...params: unknown[]) => ({
      first: async () => sql.includes("extension_publisher_keys") ? null : { plan_tier: "free" },
      all: async () => ({ results: sql.includes("extension_publisher_keys") ? params.slice(2).map(key_id => ({ key_id })) : [] }),
    }) }) };
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: activePublisherDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space"));
    const token = await mintInternalToken(secret, "tenant");
    const packageManifest = (id: string, version: string, dependencies: Array<{ extensionId: string; version: string; manifestSha256: string }> = []) =>
      validateExtensionManifest({ id, type: "extension", declaredPermissions: [], capabilityRequirements: ["extension.project_canvas"],
        ...(dependencies.length ? { dependencies } : {}), gadgets: [], daemons: [], commands: [],
        bundle: { schemaVersion: "1.0", kind: "extension_bundle", id, version, primitives: [
          { schemaVersion: "1.0", kind: "canvas", id: "dashboard", version, permissions: [], capabilityRequirements: [], lifecycle: {},
            component: "./dashboard.html", layout: "CanvasMount", dynamicPage: false },
        ] } }, { gatekeeperCapabilities: ["extension.project_canvas"] });
    const dependencyManifest = packageManifest("ext_calendar", "1.0.0");
    const dependencyPin = { extensionId: dependencyManifest.id, version: "1.0.0", manifestSha256: await digestExtensionManifest(dependencyManifest) };
    const currentManifest = packageManifest("ext_shared_root", "1.0.0");
    const candidateManifest = packageManifest("ext_shared_root", "1.2.0", [dependencyPin]);
    expect(spaceSharedDependencyExpansion(currentManifest, candidateManifest)).toEqual([dependencyPin]);
    const install = (manifest: ReturnType<typeof packageManifest>, artifactSha256: string) => space.fetch(new Request("http://space/extensions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED",
        gatekeeperCapabilities: ["extension.project_canvas"], artifactSha256, publisherId: "pub_example", publisherKeyId,
        publisherSignature: `signed-${manifest.id}-${manifest.bundle!.version}`, publisherPayloadSha256: "b".repeat(64) }),
    }));
    const rootInstall = await install(currentManifest, "a".repeat(64));
    expect(rootInstall.status, await rootInstall.clone().text()).toBe(201);
    const installationId = (await rootInstall.json() as { installationId: string }).installationId;
    const dependencyInstall = await install(dependencyManifest, "d".repeat(64));
    expect(dependencyInstall.status, await dependencyInstall.clone().text()).toBe(201);
    const imported = await space.fetch(new Request("http://space/extension-package-release/import", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", importedBy: "owner", extensionId: candidateManifest.id,
        version: "1.2.0", manifestJson: JSON.stringify(candidateManifest), artifactSha256: "c".repeat(64), publisherId: "pub_example",
        publisherKeyId, publisherSignature: "signed-candidate-release", publisherPayloadSha256: "e".repeat(64) }) }));
    expect(imported.status, await imported.clone().text()).toBe(201);
    const paused = await space.fetch(new Request("http://space/space-shared-extension-lifecycle", { method: "PATCH",
      headers: { "content-type": "application/json", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", instanceId: installationId, action: "disable" }) }));
    expect(paused.status).toBe(200);

    const claims = { version: 2, purpose: "space_shared_extension_update", tenantId: "tenant", spaceId: "space", actorId: "owner",
      installationId, extensionId: currentManifest.id, fromVersion: "1.0.0", toVersion: "1.2.0",
      sourceManifestSha256: await digestExtensionManifest(currentManifest), candidateManifestSha256: await digestExtensionManifest(candidateManifest),
      sourceArtifactSha256: "a".repeat(64), artifactSha256: "c".repeat(64), publisherId: "pub_example", publisherKeyId,
      authorityExpansion: { permissions: [], capabilities: [] }, schemaMigrationsRetained: [],
      dependencyExpansion: [dependencyPin], dependencyClosure: [dependencyPin],
      expiresAt: Date.now() + 60_000, requestId: "b2c6abf8-18ba-4ddd-bd2e-c5e1b508b0a1" };
    const payload = JSON.stringify(claims);
    const reviewToken = `${btoa(payload).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")}.${await signHmac(payload, secret)}`;
    const applied = await space.fetch(new Request("http://space/space-shared-extension-update", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": token },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "space", actorId: "owner", claims, reviewToken,
        confirmAuthorityExpansion: false, confirmSchemaMigrationsRetained: false, confirmDependencyExpansion: true }) }));
    expect(applied.status, await applied.clone().text()).toBe(200);
    expect(await applied.json()).toMatchObject({ updated: true, replayed: false, receipt: {
      dependency_expansion: [dependencyPin], dependency_closure: [dependencyPin],
    } });
    expect(storage.sql.exec<{ release_version: string; status: string }>("SELECT release_version,status FROM extension_instances WHERE instance_id=?", installationId).toArray())
      .toEqual([{ release_version: "1.2.0", status: "disabled" }]);
    expect(storage.sql.exec<{ dependency_expansion_json: string; dependency_closure_json: string }>(
      "SELECT dependency_expansion_json,dependency_closure_json FROM space_shared_extension_update_receipts WHERE installation_id=?", installationId).toArray())
      .toEqual([{ dependency_expansion_json: JSON.stringify([dependencyPin]), dependency_closure_json: JSON.stringify([dependencyPin]) }]);
  });

  it("imports publisher-attested release metadata idempotently and rejects immutable conflicts", async () => {
    const storage = createDOStorage(), secret = "cross-space-package-import-secret";
    const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb, PLATFORM_SECRET: secret } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=destination"));
    const manifest = validateExtensionManifest({ id: "ext_imported_package", type: "extension", declaredPermissions: [],
      capabilityRequirements: ["extension.project_canvas"], gadgets: [], daemons: [], commands: [], bundle: { schemaVersion: "1.0",
        kind: "extension_bundle", id: "ext_imported_package", version: "1.0.0", primitives: [{ schemaVersion: "1.0", kind: "canvas",
          id: "dashboard", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, component: "./dashboard.html",
          layout: "CanvasMount", dynamicPage: false }] } }, { gatekeeperCapabilities: ["extension.project_canvas"] });
    const manifestJson = JSON.stringify(manifest), artifactSha256 = "a".repeat(64), token = await mintInternalToken(secret, "tenant");
    const importRequest = (overrides: Record<string, unknown> = {}, authToken = token) => space.fetch(new Request("http://space/extension-package-release/import", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-internal-token": authToken },
      body: JSON.stringify({ tenantId: "tenant", spaceId: "destination", importedBy: "owner", extensionId: manifest.id, version: "1.0.0",
        manifestJson, artifactSha256, publisherId: "pub_example", publisherKeyId: "b".repeat(64), publisherSignature: "publisher-signature",
        publisherPayloadSha256: "c".repeat(64), ...overrides }),
    }));
    expect((await importRequest({}, "invalid-token")).status).toBe(403);
    const first = await importRequest();
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ imported: true, extension_id: manifest.id, version: "1.0.0", artifact_sha256: artifactSha256 });
    expect(await (await importRequest()).json()).toMatchObject({ imported: false, extension_id: manifest.id });
    const conflict = await importRequest({ artifactSha256: "d".repeat(64) });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error_code: "extension_package_release_immutable_conflict" });
    const release = await space.fetch(new Request(`http://space/extension-package-release?extension_id=${manifest.id}&version=1.0.0`));
    expect(await release.json()).toMatchObject({ release: { extension_id: manifest.id, version: "1.0.0", manifest_json: manifestJson,
      artifact_sha256: artifactSha256,
      publisher: { id: "pub_example", key_id: "b".repeat(64), signature: "publisher-signature", payload_sha256: "c".repeat(64) } } });
    expect(storage.sql.exec("SELECT host_signature FROM extension_releases WHERE extension_id=? AND version=?", manifest.id, "1.0.0")
      .toArray()[0]?.host_signature).toMatch(/^[a-f0-9]{64}$/);
  });

  it("preserves existing unscoped extension revision updates when no scoped grant exists", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    const install = (value: unknown) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: value, installedBy: "owner", tenantId: "tenant", gatekeeperCapabilities: ["native-execution"] }) }));
    expect((await install(manifest())).status).toBe(201);
    expect((await install(manifest("ffprobe"))).status).toBe(201);
    expect(storage.sql.exec("SELECT manifest_json FROM installed_extensions WHERE extension_id='ext_runtime_ffmpeg'").toArray()[0]?.manifest_json).toContain("ffprobe");
  });

  it("promotes project installations atomically to a Space extension installation", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project-a"));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,status) VALUES('project-a','space','A','active'),('project-b','space','B','active')");
    const install = (scope: string, projectId?: string, promoteExisting = false) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", scope, projectId, promoteExisting, gatekeeperCapabilities: ["native-execution"] }) }));
    expect((await install("PROJECT_SHARED", "project-a")).status).toBe(201);
    expect((await install("PROJECT_SHARED", "project-b")).status).toBe(201);
    expect((await install("SPACE_SHARED", undefined, true)).status).toBe(201);
    const rows = storage.sql.exec("SELECT scope,status,project_id FROM extension_instances WHERE extension_id='ext_runtime_ffmpeg' ORDER BY scope,project_id").toArray();
    expect(rows.filter(row => row.status === "active")).toEqual([{ scope: "SPACE_SHARED", status: "active", project_id: null }]);
    expect(rows.filter(row => row.status === "removed")).toHaveLength(2);
    const lookup = await space.fetch(new Request("http://space/extension-installations?tenant_id=tenant&space_id=space&extension_id=ext_runtime_ffmpeg"));
    expect(await lookup.json()).toMatchObject({ installations: [{ scope: "SPACE_SHARED", project_id: null }] });
  });

  it("keeps Space Assistant runtime installs distinct from Space-shared extensions and project runs", async () => {
    const storage = createDOStorage(), state = { storage };
    const space = new SpaceDO(state as never, { PLATFORM_DB: planDb } as never);
    await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id="));
    const install = (scope: string, projectId?: string) => space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: manifest(), installedBy: "owner", tenantId: "tenant", spaceId: "space", scope, projectId, gatekeeperCapabilities: ["native-execution"] }) }));
    expect((await install("SPACE_SHARED")).status).toBe(201);
    expect((await install("SPACE_ASSISTANT")).status).toBe(201);
    expect(storage.sql.exec("SELECT scope,owner_key FROM extension_instances ORDER BY scope").toArray()).toEqual([
      { scope: "SPACE_ASSISTANT", owner_key: "space:space:assistant" }, { scope: "SPACE_SHARED", owner_key: "space:space" },
    ]);
    const assistant = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id="));
    expect((await assistant.json() as { installations: Array<{ instance: { scope: string } }> }).installations.map(item => item.instance.scope).sort())
      .toEqual(["SPACE_ASSISTANT", "SPACE_SHARED"]);
    const projectRun = await space.fetch(new Request("http://space/container-installations?tenant_id=tenant&space_id=space&user_id=user&project_id=project"));
    expect((await projectRun.json() as { installations: Array<{ instance: { scope: string } }> }).installations.map(item => item.instance.scope))
      .toEqual(["SPACE_SHARED"]);
    expect((await install("SPACE_ASSISTANT", "project")).status).toBe(400);
  });
});


it("blocks runtime installs at the actor when subscription validation is unavailable or over plan", async () => {
  const request = (value = manifest()) => new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ manifest: value, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: ["native-execution"] }) });
  const unavailable = new SpaceDO({ storage: createDOStorage() } as never, {} as never);
  expect((await unavailable.fetch(request())).status).toBe(503);
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb } as never);
  const oversized = manifest(); oversized.containers[0]!.resources.memoryMb = 12288;
  expect((await space.fetch(request(oversized))).status).toBe(403);
  expect(storage.sql.exec("SELECT COUNT(*) AS count FROM installed_extensions").toArray()[0]?.count).toBe(0);
  expect((await space.fetch(request())).status).toBe(201);
});

it("atomically caps concurrent installed runtimes by workspace subscription allowance", async () => {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_DB: planDb } as never);
  const responses = await Promise.all(Array.from({ length: 24 }, (_, index) => {
    const value = manifest(); value.id = `ext_runtime_${index}`;
    return space.fetch(new Request("http://space/extensions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: value, installedBy: "owner", tenantId: "tenant", spaceId: "space", scope: "SPACE_SHARED", gatekeeperCapabilities: ["native-execution"] }) }));
  }));
  expect(responses.filter(response => response.status === 201)).toHaveLength(2);
  expect(storage.sql.exec("SELECT COUNT(*) AS count FROM extension_instances WHERE status='active'").toArray()[0]?.count).toBe(2);
});
