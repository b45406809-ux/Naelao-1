import { describe, expect, it } from "vitest";
import { isProvisionMessage } from "../../workers/provisioner/src/message-contract.js";
import { balancedGroup, objectLiteralKeys, read, typeLiteralKeys } from "./helpers/repo";

// Queue boundaries from docs/quality/inventory/queues.json (top-level scope):
//   naelao-provisioning-queue  spaces -> provisioner
//   naelao-notifications-queue workflows -> notifications
//   naelao-events              workflows|knowledge|spaces|billing -> workflows (queue-consumer.ts)
// Producer and consumer define their message types independently, so a rename (or a new event type
// nobody consumes) is invisible to tsc. These tests compare the two sides.

describe("provisioning queue: spaces ProvisionMessage <-> provisioner contract", () => {
  const producerTypes = read("workers/spaces/src/create-space.ts");
  const consumerTypes = read("workers/provisioner/src/message-contract.ts");
  const producerKeys = typeLiteralKeys(producerTypes, producerTypes.indexOf("export interface ProvisionMessage"));
  const consumerKeys = typeLiteralKeys(consumerTypes, consumerTypes.indexOf("export interface ProvisionMessage"));

  it("both declarations carry the same fields", () => {
    expect([...producerKeys].sort()).toEqual([...consumerKeys].sort());
  });

  it("the message the producer really builds passes the consumer's runtime validator", () => {
    const at = producerTypes.indexOf("const provisionMessage: ProvisionMessage = {");
    const built = objectLiteralKeys(producerTypes, at);
    expect(built).toEqual(expect.arrayContaining(["type", "spaceId", "tenantId", "spaceTypeId", "spaceName", "requestedAt"]));
    const sample: Record<string, unknown> = {
      type: "space_provision", spaceId: "sp_1", tenantId: "t_1", spaceTypeId: "launchpad", spaceName: "My Space",
      templateId: "tpl_1", userId: "user_1", requestedAt: new Date().toISOString(),
    };
    for (const key of built) expect(key in sample || key.startsWith("...") , `producer field ${key} has no sample value`).toBe(true);
    expect(isProvisionMessage(sample)).toBe(true);
    // Renaming any producer field must make the real consumer reject the message.
    expect(isProvisionMessage({ ...sample, spaceTypeId: undefined, space_type_id: "launchpad" })).toBe(false);
    expect(isProvisionMessage({ ...sample, tenantId: undefined, tenant_id: "t_1" })).toBe(false);
  });
});

describe("notifications queue: workflows producers <-> notifications NotificationMessage", () => {
  const consumer = read("workers/notifications/src/index.ts");
  const at = consumer.indexOf("interface NotificationMessage");
  const accepted = typeLiteralKeys(consumer, at);
  const unionText = /type:\s*([^;]+);/.exec(balancedGroup(consumer, at))?.[1] ?? "";
  const acceptedTypes = [...unionText.matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string);

  const producerSrc = read("workers/workflows/src/workflows/dunning-recovery.ts");
  const sends = [...producerSrc.matchAll(/NOTIFICATIONS_QUEUE\.send\(/g)].map((m) => m.index as number + m[0].length);

  it("finds the producers", () => {
    expect(sends.length).toBeGreaterThanOrEqual(3);
    expect(acceptedTypes).toEqual(expect.arrayContaining(["email", "in_app"]));
  });

  it("every field a producer sends is a field the consumer's message type declares", () => {
    for (const from of sends) {
      const keys = objectLiteralKeys(producerSrc, from);
      expect(keys.filter((k) => !accepted.includes(k)), `send at offset ${from}`).toEqual([]);
    }
  });

  it("every message `type` a producer sends is one the consumer handles", () => {
    for (const from of sends) {
      const body = balancedGroup(producerSrc, from);
      const type = /type:\s*"([a-z_]+)"/.exec(body)?.[1];
      expect(acceptedTypes).toContain(type);
    }
  });
});

describe("events queue: producers' event types <-> workflows queue-consumer switch", () => {
  const consumer = read("workers/workflows/src/queue-consumer.ts");
  const handled = new Set([...consumer.matchAll(/case "([a-z._]+)":/g)].map((m) => m[1] as string));

  // [file, text anchoring the send]; the event `type` is the first `type: "..."` literal at or after it
  // (for `send(variable)` the anchor is the variable's declaration).
  const producers: Array<[string, string]> = [
    ["workers/workflows/src/workflows/SpaceProvisioningWorkflow.ts", "const eventPayload = {"],
    ["workers/workflows/src/workflows/DataErasureWorkflow.ts", "EVENTS_QUEUE.send({"],
    ["workers/knowledge/src/index.ts", "EVENTS_QUEUE.send({ type:"],
    ["workers/spaces/src/erasure-request-state.ts", "const message: ErasureQueueMessage = {"],
    ["workers/billing/src/lemon-squeezy.ts", 'type: "dunning"'],
  ];
  const produced = producers.map(([file, anchor]) => {
    const src = read(file);
    const at = src.indexOf(anchor);
    expect(at, `${file} anchor`).toBeGreaterThan(-1);
    return { file, type: /type:\s*"([a-z._]+)"/.exec(src.slice(at))?.[1] as string };
  });

  it("consumer handles the four event types the platform relies on", () => {
    expect([...handled].sort()).toEqual(["data.erasure", "dunning", "kb.ingest", "org.erased", "space.provision", "space.provisioned"]);
  });

  // KNOWN MISMATCH (finding): SpaceProvisioningWorkflow.ts:117 emits `space.provisioned` and
  // DataErasureWorkflow.ts:338 emits `org.erased` onto naelao-events, but the only consumer
  // (workers/workflows/src/queue-consumer.ts:91-95) has no case for them: `message.retry()` until the
  // DLQ. Pinned as a set so a NEW unconsumed event fails CI and a fix (add a case or stop emitting)
  // fails this assertion until the entry is removed.
  const KNOWN_UNCONSUMED: string[] = [];
  it("every produced event type is consumed, except the pinned known gaps", () => {
    const unconsumed = produced.filter((p) => !handled.has(p.type)).map((p) => p.type).sort();
    expect(unconsumed).toEqual(KNOWN_UNCONSUMED);
  });

  it("data.erasure: every field the consumer requires is written by the spaces producer", () => {
    const src = read("workers/spaces/src/erasure-request-state.ts");
    const keys = objectLiteralKeys(src, src.indexOf("const message: ErasureQueueMessage = {"));
    const requires = [...(/case "data\.erasure":([\s\S]*?)createWorkflowOnce/.exec(consumer)?.[1] ?? "").matchAll(/body\.(\w+)/g)].map((m) => m[1] as string);
    expect(requires.length).toBeGreaterThan(3);
    expect(requires.filter((r) => r !== "type" && !keys.includes(r))).toEqual([]);
  });

  it("kb.ingest: every field the consumer requires is written by the knowledge producer", () => {
    const src = read("workers/knowledge/src/index.ts");
    const at = src.indexOf("EVENTS_QUEUE.send({\n        type: \"kb.ingest\"") >= 0 ? src.indexOf("EVENTS_QUEUE.send({\n        type: \"kb.ingest\"") : src.indexOf('EVENTS_QUEUE.send({ type: "kb.ingest"');
    const keys = objectLiteralKeys(src, at);
    const requires = [...(/case "kb\.ingest":([\s\S]*?)const activeSpace/.exec(consumer)?.[1] ?? "").matchAll(/body\.(\w+)/g)].map((m) => m[1] as string);
    expect(requires).toEqual(expect.arrayContaining(["docId", "spaceId", "tenantId", "projectId", "r2Key", "title", "contentType"]));
    expect(requires.filter((r) => !keys.includes(r))).toEqual([]);
  });
});
