import { describe, expect, it } from "vitest";
import type { DurableWorkflowIdentity } from "@naelao/agent-sdk";
import { MAX_WORKFLOW_EFFECTS, WorkflowJournal, type WorkflowJournalRecord, type WorkflowJournalStorage } from "./workflow-state.js";

function storageFixture() {
  const values = new Map<string, unknown>();
  const input = { schema: 1 as const, r2_key: "workflow-artifacts/tenant/space/run/input.json", sha256: "b".repeat(64), bytes: 2 };
  let transactionTail: Promise<unknown> = Promise.resolve();
  const storage: WorkflowJournalStorage = {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => { values.set(key, structuredClone(value)); },
    transaction: async <T>(callback: (storage: WorkflowJournalStorage) => Promise<T>) => {
      const result = transactionTail.then(() => callback(storage));
      transactionTail = result.catch(() => undefined);
      return result;
    },
  };
  values.set("run", { usedCredits: 0, activeEffects: [], usageUncertain: false, input, artifactKeys: [input.r2_key], artifactBytes: input.bytes, effectCount: 0, cleanupPending: false, status: "running" } as WorkflowJournalRecord);
  return { storage, values };
}

describe("WorkflowJournal usage accounting", () => {
  it("rejects a start-key replay whose persisted group binding changed", async () => {
    const fixture = storageFixture();
    const input = { schema: 1 as const, r2_key: "workflow-artifacts/tenant/space/run/input.json", sha256: "b".repeat(64), bytes: 2 };
    const identity = { schema: 1, runId: "run", tenantId: "tenant", spaceId: "space", projectId: "bot", actorId: "owner",
      agentId: "agent", installationId: "install", definitionId: "workflow", grantVersion: "grant", codeDigest: "a".repeat(64),
      codeKey: "workflow-code/tenant/space/code.js", startKey: "start-key", expiresAt: Date.now() + 60_000,
      workflowClass: "vertical_extension", capabilities: ["group.read"],
      groupBinding: { threadId: "group-a", sessionId: "session-a", botId: "bot", installationGeneration: 2 },
    } as DurableWorkflowIdentity;
    const run = fixture.values.get("run") as WorkflowJournalRecord;
    Object.assign(run, { identity, input, inputDigest: input.sha256 });
    fixture.values.set("run", run);

    const journal = new WorkflowJournal(fixture.storage);
    await expect(journal.initialize(identity, input, {})).resolves.toMatchObject({ identity });
    await expect(journal.initialize({ ...identity, groupBinding: { ...identity.groupBinding!, threadId: "group-b" } }, input, {}))
      .rejects.toThrow("workflow_start_key_conflict");
  });

  it("records bounded durable step checkpoints idempotently and rejects conflicting replay", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    await journal.reserveArtifact({ schema: 1, r2_key: "workflow-artifacts/tenant/space/run/step-1.json", sha256: "c".repeat(64), bytes: 12 });
    const pointer = { schema: 1 as const, r2_key: "workflow-artifacts/tenant/space/run/step-1.json", sha256: "c".repeat(64), bytes: 12 };
    const first = await journal.recordCheckpoint("fetch-source", pointer);
    const replay = await journal.recordCheckpoint("fetch-source", pointer);
    expect(replay).toEqual(first);
    expect((await journal.read())).toMatchObject({ checkpointSequence: 1, checkpoints: [first] });
    await expect(journal.recordCheckpoint("fetch-source", { ...pointer, sha256: "d".repeat(64) })).rejects.toThrow("workflow_checkpoint_conflict");
    await journal.recordCheckpoint("publish-review", { ...pointer, r2_key: "workflow-artifacts/tenant/space/run/step-2.json", sha256: "e".repeat(64) });
    expect((await journal.read()).checkpointSequence).toBe(2);
  });

  it("atomically accumulates concurrent credit measurements", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const increments = await Promise.all([
      journal.addUsedCredits(0.25),
      journal.addUsedCredits(1.5),
      journal.addUsedCredits(2.25),
      journal.addUsedCredits(0.75),
    ]);
    expect(increments.at(-1)).toBe(4.75);
    expect((fixture.values.get("run") as { usedCredits: number }).usedCredits).toBe(4.75);
  });

  it("rejects invalid usage increments without changing the journal", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    await expect(journal.addUsedCredits(-1)).rejects.toThrow("workflow_usage_invalid");
    await expect(journal.addUsedCredits(Number.POSITIVE_INFINITY)).rejects.toThrow("workflow_usage_invalid");
    expect((fixture.values.get("run") as { usedCredits: number }).usedCredits).toBe(0);
  });

  it("commits an effect receipt and its measured credits together", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const resourceReceipt = { kind: "structured_data" as const, installationId: "install-a", projectId: "project-a", principalId: "actor-a",
      gadgetId: "catalog", table: "records", operation: "insert" as const, requestSha256: "c".repeat(64), requestBytes: 73,
      status: "prepared" as const, preparedAt: Date.now() };
    const { effect } = await journal.prepareExternalEffect("effect-a", "extension.gadget.insert", "digest-a", resourceReceipt);
    const result = { schema: 1 as const, r2_key: "result", sha256: "a".repeat(64), bytes: 2 };
    await journal.commitEffect(effect, result, 1.75);
    await journal.commitEffect(effect, result, 1.75);
    expect(fixture.values.get("effect:effect-a")).toMatchObject({ status: "committed", result: { r2_key: "result" },
      resourceReceipt: { kind: "structured_data", installationId: "install-a", projectId: "project-a", principalId: "actor-a",
        gadgetId: "catalog", table: "records", operation: "insert", requestSha256: "c".repeat(64), requestBytes: 73,
        status: "completed", responseSha256: "a".repeat(64), responseBytes: 2, meteredCredits: 1.75 } });
    expect((fixture.values.get("run") as { usedCredits: number }).usedCredits).toBe(1.75);
    expect((fixture.values.get("run") as WorkflowJournalRecord).activeEffects).toEqual([]);
  });

  it("does not commit an effect receipt when its usage increment is invalid", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const { effect } = await journal.prepareExternalEffect("effect-a", "extension.gadget.insert", "digest-a", {
      kind: "structured_data", installationId: "install-a", projectId: "project-a", principalId: "actor-a", gadgetId: "catalog", table: "records",
      operation: "insert", requestSha256: "c".repeat(64), requestBytes: 73, status: "prepared", preparedAt: Date.now(),
    });
    await expect(journal.commitEffect(effect, { schema: 1, r2_key: "result", sha256: "a".repeat(64), bytes: 2 }, Number.NaN)).rejects.toThrow("workflow_usage_invalid");
    expect(fixture.values.get("effect:effect-a")).toMatchObject({ status: "prepared", resourceReceipt: { status: "prepared" } });
    expect((fixture.values.get("run") as { usedCredits: number }).usedCredits).toBe(0);
  });

  it("reopens an uncertain job broker receipt for its D1 idempotency key but never reopens other effects", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const { effect } = await journal.prepareExternalEffect("job-step", "extension.resource.jobs", "digest-job", {
      kind: "jobs", installationId: "install-a", projectId: "project-a", principalId: "actor-a", requirementId: "background",
      operation: "enqueue", targetWorkflowId: "process_job", requestSha256: "c".repeat(64), requestBytes: 128,
      status: "prepared", preparedAt: Date.now(),
    });
    await journal.markIndeterminate(effect);
    const reopened = await journal.reopenIdempotentJobEffect(effect);
    expect(reopened).toMatchObject({ status: "prepared", resourceReceipt: { kind: "jobs", status: "prepared" } });
    expect((await journal.read()).activeEffects).toEqual(["job-step"]);
    await journal.commitEffect(reopened, { schema: 1, r2_key: "job-result", sha256: "f".repeat(64), bytes: 2 }, 0.25);
    expect((await journal.read()).usageUncertain).toBe(false);

    const { effect: objectEffect } = await journal.prepareExternalEffect("object-step", "extension.resource.objects", "digest-object", {
      kind: "objects", installationId: "install-a", projectId: "project-a", principalId: "actor-a", requirementId: "cache",
      objectKeySha256: "d".repeat(64), operation: "put", requestSha256: "e".repeat(64), requestBytes: 8,
      status: "prepared", preparedAt: Date.now(),
    });
    await expect(journal.reopenIdempotentJobEffect(objectEffect)).rejects.toThrow("workflow_effect_reconciliation_required");
  });

  it("admits vertical extension effects only against the reserved run budget", async () => {
    const fixture = storageFixture();
    const run = fixture.values.get("run") as WorkflowJournalRecord;
    Object.assign(run, { identity: { workflowClass: "vertical_extension" }, budgetCredits: 1 });
    fixture.values.set("run", run);
    const journal = new WorkflowJournal(fixture.storage);
    const receipt = { kind: "objects" as const, installationId: "install-a", projectId: "project-a", principalId: "actor-a",
      requirementId: "project-cache", objectKeySha256: "d".repeat(64), operation: "put" as const, requestSha256: "c".repeat(64),
      requestBytes: 128, status: "prepared" as const, meteringUnit: "byte" as const, meteredUnits: 128, preparedAt: Date.now() };

    const outcomes = await Promise.allSettled([
      journal.prepareExternalEffect("resource-1", "extension.resource.objects", "digest-1", receipt),
      journal.prepareExternalEffect("resource-2", "extension.resource.objects", "digest-2", receipt),
    ]);
    const prepared = outcomes.filter(outcome => outcome.status === "fulfilled");
    expect(prepared).toHaveLength(1);
    expect(outcomes.filter(outcome => outcome.status === "rejected").map(outcome => (outcome as PromiseRejectedResult).reason.message))
      .toEqual(["workflow_extension_budget_exhausted"]);
    const effect = (prepared[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof journal.prepareExternalEffect>>>).value.effect;
    expect(effect.reservedCredits).toBe(1);
    await expect(journal.prepareExternalEffect(effect.key, effect.operation, effect.inputDigest, receipt)).resolves.toMatchObject({ created: false });
    expect((fixture.values.get("run") as WorkflowJournalRecord).effectCount).toBe(1);
    await journal.markIndeterminate(effect);
    expect(fixture.values.get("effect:resource-1")).toMatchObject({ reservedCredits: 1, status: "indeterminate", resourceReceipt: { status: "unknown" } });
  });

  it("rejects a vertical extension resource effect without an authorized budget reservation", async () => {
    const fixture = storageFixture();
    const run = fixture.values.get("run") as WorkflowJournalRecord;
    Object.assign(run, { identity: { workflowClass: "vertical_extension" } });
    fixture.values.set("run", run);
    const journal = new WorkflowJournal(fixture.storage);
    await expect(journal.prepareExternalEffect("resource-1", "extension.resource.objects", "digest-1", {
      kind: "objects", installationId: "install-a", projectId: "project-a", principalId: "actor-a", requirementId: "project-cache",
      objectKeySha256: "d".repeat(64), operation: "put", requestSha256: "c".repeat(64), requestBytes: 128, status: "prepared", preparedAt: Date.now(),
    })).rejects.toThrow("workflow_extension_budget_required");
    expect(fixture.values.has("effect:resource-1")).toBe(false);
  });

  it("rejects settlement above the reserved per-effect budget", async () => {
    const fixture = storageFixture();
    const run = fixture.values.get("run") as WorkflowJournalRecord;
    Object.assign(run, { identity: { workflowClass: "vertical_extension" }, budgetCredits: 2 });
    fixture.values.set("run", run);
    const journal = new WorkflowJournal(fixture.storage);
    const { effect } = await journal.prepareExternalEffect("resource-1", "extension.resource.objects", "digest-1", {
      kind: "objects", installationId: "install-a", projectId: "project-a", principalId: "actor-a", requirementId: "project-cache",
      objectKeySha256: "d".repeat(64), operation: "put", requestSha256: "c".repeat(64), requestBytes: 128, status: "prepared", preparedAt: Date.now(),
    });
    await expect(journal.commitEffect(effect, { schema: 1, r2_key: "result", sha256: "a".repeat(64), bytes: 2 }, 2)).rejects.toThrow("workflow_effect_budget_exceeded");
    expect(fixture.values.get("effect:resource-1")).toMatchObject({ status: "prepared" });
  });

  it("prevents new effects after terminal cleanup begins and expires stale in-flight receipts", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const run = fixture.values.get("run") as WorkflowJournalRecord;
    Object.assign(run, { status: "running", cleanupPending: false, identity: { expiresAt: Date.now() + 60_000 } });
    fixture.values.set("run", run);
    const { effect } = await journal.prepareExternalEffect("effect-a", "extension.gadget.update", "digest-a", {
      kind: "structured_data", installationId: "install-a", projectId: "project-a", principalId: "actor-a", gadgetId: "catalog", table: "records",
      operation: "update", requestSha256: "c".repeat(64), requestBytes: 73, status: "prepared", preparedAt: Date.now(),
    });
    expect((await journal.read()).activeEffects).toEqual(["effect-a"]);
    Object.assign(fixture.values.get("run") as WorkflowJournalRecord, { status: "cancelled", cleanupPending: true });
    await expect(journal.prepareExternalEffect("effect-b", "agent.run", "digest-b")).rejects.toThrow("workflow_already_terminal");
    await journal.expireStaleEffects(Date.now() + 1);
    expect(fixture.values.get("effect:effect-a")).toMatchObject({ status: "indeterminate", resourceReceipt: { status: "unknown" } });
    expect((await journal.read()).activeEffects).toEqual([]);
    expect((await journal.read()).usageUncertain).toBe(true);
    await journal.markIndeterminate(effect);
    expect((await journal.read()).usageUncertain).toBe(true);
  });

  it("caps cumulative artifact count and bytes while treating identical artifacts idempotently", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const pointer = (index: number, bytes = 1) => ({ schema: 1 as const, r2_key: `workflow-artifacts/tenant/space/run/${index}.json`, sha256: "a".repeat(64), bytes });
    await journal.reserveArtifact(pointer(1));
    await journal.reserveArtifact(pointer(1));
    expect((await journal.read()).artifactKeys).toHaveLength(2);
    await expect(journal.reserveArtifact(pointer(2, 64 * 1024 * 1024))).rejects.toThrow("workflow_artifact_budget_exceeded");
    for (let index = 2; index < 256; index++) await journal.reserveArtifact(pointer(index));
    await expect(journal.reserveArtifact(pointer(256))).rejects.toThrow("workflow_artifact_budget_exceeded");
  });

  it("caps total effect receipts without breaking idempotent replay of existing keys", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const first = await journal.prepareEffect("effect-a", "agent.run", "digest-a");
    Object.assign(fixture.values.get("run") as WorkflowJournalRecord, { effectCount: MAX_WORKFLOW_EFFECTS });
    await expect(journal.prepareEffect("effect-a", "agent.run", "digest-a")).resolves.toMatchObject({ created: false });
    await expect(journal.prepareEffect("effect-b", "agent.run", "digest-b")).rejects.toThrow("workflow_effect_budget_exceeded");
    expect(first.created).toBe(true);
  });

  it("accumulates run resource units durably and once per committed effect", async () => {
    const fixture = storageFixture();
    const journal = new WorkflowJournal(fixture.storage);
    const result = { schema: 1 as const, r2_key: "result", sha256: "a".repeat(64), bytes: 2 };
    const { effect } = await journal.prepareExternalEffect("effect-u", "extension.gadget.insert", "digest-u");
    await journal.commitEffect(effect, result, 0, { unit: "byte", units: 300 });
    await journal.commitEffect(effect, result, 0, { unit: "byte", units: 300 });
    const second = await journal.prepareExternalEffect("effect-v", "extension.gadget.insert", "digest-v");
    await journal.commitEffect(second.effect, result, 0, { unit: "request", units: 1 });
    expect((await journal.read()).resourceUnits).toEqual({ invocations: 1, jobUnits: 0, bytes: 300 });
    // Without units (flag off) the journal gains no resourceUnits field.
    const off = storageFixture();
    const offJournal = new WorkflowJournal(off.storage);
    const prepared = await offJournal.prepareExternalEffect("effect-w", "extension.gadget.insert", "digest-w");
    await offJournal.commitEffect(prepared.effect, result, 0);
    expect(await offJournal.read()).not.toHaveProperty("resourceUnits");
  });
});
