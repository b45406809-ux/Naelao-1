import { describe, expect, it, vi } from "vitest";
import billingWorker from "../../workers/billing/src/index.js";
import { queue as analyticsQueue } from "../../workers/analytics/src/index.js";
import { enqueueAgentTicks, handleWorkerQueue } from "../../workers/agents/src/index.js";
import { isChannelSessionQueueMessage } from "../../workers/agents/src/channels/session-queue.js";
import { balancedGroup, objectLiteralKeys, read, typeLiteralKeys } from "./helpers/repo";

// Queue boundaries not covered by queue-messages.contract.test.ts (provisioning / notifications / events):
//   naelao-agent-ticks      agents (scheduled sweep + extension-jobs outbox) -> agents consumer
//   naelao-channel-sessions agents (email inbound, AgentMail notification, provider-event sweep) -> agents
//   naelao-billing-events   billing -> billing consumer
//   naelao-analytics        workflows (DataErasureWorkflow) -> analytics consumer
// Producers and consumers declare their message types independently; these tests compare the two sides
// using the real exported functions where a producer can run under Node.

const execQueue = (queue: string, bodies: unknown[]) => {
  const acked: number[] = [];
  const retried: number[] = [];
  const batch = {
    queue,
    messages: bodies.map((body, i) => ({ id: `m${i}`, body, ack: () => acked.push(i), retry: () => retried.push(i) })),
  };
  return { batch: batch as never, acked, retried };
};

// ── agent-ticks ───────────────────────────────────────────────────────────────────────────────────────
describe("agent-ticks queue: enqueueAgentTicks / extension-jobs producers <-> handleAgentTick", () => {
  const agents = read("workers/agents/src/index.ts");
  const jobs = read("workers/agents/src/workflows/extension-jobs.ts");
  const interfaceAt = agents.indexOf("interface AgentTickMessage");
  const declared = typeLiteralKeys(agents, interfaceAt);
  const declaredKinds = [...(/kind:\s*([^;]+);/.exec(balancedGroup(agents, interfaceAt))?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string).sort();
  const handlerSrc = agents.slice(agents.indexOf("async function handleAgentTick("), agents.indexOf("async function handleAgentTick(") + 9000);

  // Fields handleAgentTick refuses to run without (it silently `return`s, i.e. a dropped tick, not an error).
  const REQUIRED: Record<string, string[]> = {
    scheduled_job: ["jobId"],
    extension_job: ["jobId"],
    connector_poll: ["connectorName", "connectorId", "connectorAuthorizationRevision"],
    user_daily_digest: ["userId", "localDate"],
    heartbeat: [], daily_digest: [], project_steward_review: [],
  };

  it("the declared kinds are exactly the ones the consumer's required-field table knows", () => {
    expect(declaredKinds).toEqual(Object.keys(REQUIRED).sort());
  });

  it("handleAgentTick still guards the fields this contract treats as required", () => {
    expect(handlerSrc).toContain('msg.kind === "scheduled_job" && !msg.jobId');
    expect(handlerSrc).toMatch(/msg\.kind === "extension_job"\)\s*\{\s*if \(!msg\.jobId\) return;/);
    expect(handlerSrc).toContain("!msg.connectorName || !msg.connectorId || !msg.connectorAuthorizationRevision");
  });

  it("the real enqueueAgentTicks emits every kind, each carrying the fields its consumer requires", async () => {
    const row = (extra: Record<string, unknown>) => ({ space_id: "space-1", tenant_id: "tenant-1", ...extra });
    const sent: Array<Record<string, unknown>> = [];
    const db = {
      prepare(sql: string) {
        let args: unknown[] = [];
        const stmt = {
          bind(...a: unknown[]) { args = a; return stmt; },
          async all() {
            const cursor = String(args[0] ?? args[args.length - 2] ?? "");
            if (cursor !== "" && !/^\d+$/.test(cursor)) return { results: [] }; // one page per roster
            if (/FROM mcp_servers/.test(sql)) return { results: [row({ id: "conn-1", name: "gumroad", updated_at: "2026-01-01T00:00:00Z" })] };
            if (/FROM channel_links/.test(sql)) return { results: [row({})] };
            if (/FROM scheduled_jobs/.test(sql)) {
              return { results: [row({ id: "job-1", project_id: "p1", cron_expression: "* * * * *", last_run_at: null, created_at: "2020-01-01 00:00:00", quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC" })] };
            }
            if (/last_digest_sent_at/.test(sql)) {
              return { results: [{ id: "root-1", tenant_id: "tenant-1", config_json: JSON.stringify({ productConfig: { notificationsConfig: { dailyDigestEnabled: true } } }), last_digest_sent_at: null }] };
            }
            if (/project_steward_runs/.test(sql)) return { results: [row({})] };
            return { results: [] };
          },
          async run() { return { meta: { changes: 1 } }; },
          async first() { return null; },
        };
        return stmt;
      },
    };
    const env = {
      PLATFORM_SECRET: "s", PLATFORM_DB: db, ANALYTICS: { writeDataPoint() {} },
      SPACES_WORKER: { fetch: async () => new Response("{}", { status: 404 }) },
      AGENT_TICKS: { async sendBatch(messages: Array<{ body: Record<string, unknown> }>) { sent.push(...messages.map((m) => m.body)); } },
    };
    await enqueueAgentTicks(env as never);
    const kinds = [...new Set(sent.map((m) => m.kind as string))].sort();
    // connector_poll needs a pollable connector id from the registry; assert it only if the fake roster reached it.
    expect(kinds).toEqual(expect.arrayContaining(["daily_digest", "heartbeat", "project_steward_review", "scheduled_job"]));
    for (const message of sent) {
      const required = REQUIRED[message.kind as string];
      expect(required, `unknown kind ${String(message.kind)}`).toBeDefined();
      for (const field of ["spaceId", "tenantId", "request_id", ...(required ?? [])]) expect(message[field], `${String(message.kind)}.${field}`).toEqual(expect.any(String));
      expect(Object.keys(message).filter((k) => !declared.includes(k)), `${String(message.kind)} sends undeclared fields`).toEqual([]);
    }
    const queueConsumer = agents.slice(agents.indexOf("async function handleAgentTicksQueue("));
    expect(queueConsumer).toContain('request_id: message.body.request_id ?? null');
    expect(jobs).toContain('request_id: crypto.randomUUID()');
  });

  it("the static producer literals (all five roster builders) only use declared fields and kinds", () => {
    const producerStart = agents.indexOf("async function enqueueAgentTicks(");
    const producerEnd = agents.indexOf("async function handleAgentTick(", producerStart);
    expect(producerStart).toBeGreaterThan(-1);
    expect(producerEnd).toBeGreaterThan(producerStart);
    const producer = agents.slice(producerStart, producerEnd);
    const pushes = [...producer.matchAll(/messages\.push\(\{ body: \{/g)]
      .map((m) => (m.index as number) + m[0].length - 1)
      .filter((at) => /kind:\s*"[a-z_]+"/.test(balancedGroup(producer, at)));
    expect(pushes.length).toBeGreaterThanOrEqual(5);
    const kinds = new Set<string>();
    for (const at of pushes) {
      const keys = objectLiteralKeys(producer, at);
      expect(keys.filter((k) => !declared.includes(k)), `push at offset ${at}`).toEqual([]);
      kinds.add(/kind:\s*"([a-z_]+)"/.exec(balancedGroup(producer, at))?.[1] as string);
      const required = REQUIRED[/kind:\s*"([a-z_]+)"/.exec(balancedGroup(producer, at))?.[1] as string] ?? [];
      expect(keys, `push at offset ${at}`).toEqual(expect.arrayContaining(["spaceId", "tenantId", ...required]));
    }
    expect([...kinds].sort()).toEqual(declaredKinds.filter((k) => !["extension_job", "user_daily_digest"].includes(k)));

    const userDigest = read("workers/agents/src/user-daily-digest.ts");
    const userDigestType = typeLiteralKeys(userDigest, userDigest.indexOf("export interface UserDigestMessage"));
    expect(userDigestType).toEqual(expect.arrayContaining(["kind", "spaceId", "tenantId", "userId", "localDate", "request_id"]));
    expect(userDigest).toContain('kind: "user_daily_digest", spaceId: row.space_id, tenantId: row.tenant_id, userId: row.user_id, localDate: due.localDate');
    expect(producer).toContain("enqueueUserDailyDigests(env)");
  });

  it("extension-jobs queueJob sends an `extension_job` the consumer accepts (fields declared + jobId present)", () => {
    const at = jobs.indexOf('queue.send({ kind: "extension_job"');
    expect(at).toBeGreaterThan(-1);
    const keys = objectLiteralKeys(jobs, at + "queue.send(".length);
    expect(keys.sort()).toEqual(["jobId", "kind", "request_id", "spaceId", "tenantId"]);
    expect(keys.filter((k) => !declared.includes(k))).toEqual([]);
    expect(read("workers/agents/src/workflows/extension-jobs.ts")).toContain('interface ExtensionJobQueueMessage { kind: "extension_job"; tenantId: string; spaceId: string; jobId: string; request_id?: string }');
  });

  it("the agents consumer routes by queue name: agent-ticks queues vs channel-sessions queues never overlap", () => {
    const routing = /\/\^(naelao-channel-sessions[^/]*)\$\//.exec(agents.slice(agents.indexOf("async function handleWorkerQueue")));
    expect(routing?.[1]).toBe("naelao-channel-sessions(?:-(?:staging|production))?");
    const re = new RegExp(`^${routing?.[1]}$`);
    const queues = JSON.parse(read("docs/quality/inventory/queues.json")).queues as Array<{ queue: string; role: string; worker: string }>;
    for (const q of queues.filter((x) => x.role === "consumer" && x.worker === "agents")) {
      expect(re.test(q.queue), q.queue).toBe(q.queue.startsWith("naelao-channel-sessions"));
    }
  });
});

// ── channel-sessions ──────────────────────────────────────────────────────────────────────────────────
describe("channel-sessions queue: producers <-> isChannelSessionQueueMessage / handleWorkerQueue", () => {
  const sample: Record<string, unknown> = {
    type: "x", request_id: "req-1",
    channel_type: "email", space_id: "sp1", tenant_id: "t1", project_id: "pr1", end_user_id: "user@example.com", content: "hi", metadata: { provider: "x" },
    tenantId: "t1", spaceId: "sp1", projectId: "pr1", agentId: "a1", connectionId: "c1", accountId: "acc1", subscriptionId: "sub1",
    eventId: "e1", deliveryId: "d1", serviceId: "svc1", eventType: "message.received", threadRef: "th1", dataRef: "dr1",
  };
  const withSample = (keys: string[], type: string) => {
    for (const key of keys) expect(key in sample, `no sample value for producer field ${key}`).toBe(true);
    return Object.fromEntries(keys.map((k) => [k, sample[k]])) as Record<string, unknown> & { type?: string };
  };

  const producers: Array<{ label: string; file: string; anchor: string; type: string; open?: number }> = [
    { label: "email inbound (inbound.ts)", file: "workers/agents/src/communications/inbound.ts", anchor: "env.CHANNEL_SESSIONS.send(", type: "inbound_channel" },
    { label: "AgentMail notification (agentmail.ts)", file: "workers/agents/src/communications/agentmail.ts", anchor: "const queueMessage={", type: "provider_event_reference" },
    { label: "provider-event sweep (index.ts)", file: "workers/agents/src/index.ts", anchor: "env.CHANNEL_SESSIONS.send({type:", type: "provider_event_reference" },
  ];

  for (const p of producers) {
    it(`${p.label}: the keys it writes build a message the real consumer validator accepts`, () => {
      const src = read(p.file);
      const at = src.indexOf(p.anchor);
      expect(at, p.anchor).toBeGreaterThan(-1);
      const keys = objectLiteralKeys(src, at);
      const declared = new Set(["type", "request_id", ...(p.type === "inbound_channel"
        ? ["channel_type", "space_id", "tenant_id", "project_id", "end_user_id", "content", "metadata"]
        : ["tenantId", "spaceId", "projectId", "agentId", "connectionId", "accountId", "subscriptionId", "eventId", "deliveryId", "serviceId", "eventType", "threadRef", "dataRef"])]);
      expect(keys.filter((k) => !declared.has(k)), "fields the consumer does not know").toEqual([]);
      const message = { ...withSample(keys.filter((k) => k !== "type"), p.type), type: p.type };
      expect(isChannelSessionQueueMessage(message)).toBe(true);
      // Dropping any key the producer always writes (all but the optional spreads) must make the consumer reject it.
      const optional = new Set(["project_id", "projectId", "request_id"]);
      for (const key of keys.filter((k) => k !== "type" && !optional.has(k))) {
        expect(isChannelSessionQueueMessage({ ...message, [key]: undefined }), `without ${key}`).toBe(false);
      }
    });
  }

  it("the provider-event sweep selects every column it forwards", () => {
    const src = read("workers/agents/src/index.ts");
    const at = src.indexOf("async function sweepPendingProviderEventRuns");
    const body = src.slice(at, at + 1800);
    for (const column of ["tenant_id", "space_id", "project_id", "agent_id", "connection_id", "account_id", "subscription_id", "event_id", "delivery_id", "service_id", "event_type", "thread_ref", "data_ref"]) {
      expect(body, column).toContain(`${column}`);
    }
  });

  it("`space_trigger` has a consumer but no producer anywhere (dead branch, pinned)", () => {
    const consumer = read("workers/agents/src/channels/session-queue.ts");
    expect(consumer).toContain('value.type === "space_trigger"');
    for (const file of ["workers/agents/src/index.ts", "workers/agents/src/communications/inbound.ts", "workers/agents/src/communications/agentmail.ts", "workers/agents/src/do/NaelaoAgentDO.ts"]) {
      expect(read(file), file).not.toMatch(/CHANNEL_SESSIONS\??\.send\(\s*\{\s*type:\s*["']space_trigger["']/);
    }
  });

  it("handleWorkerQueue on a channel-sessions queue retries an invalid body instead of acking it", async () => {
    const { batch, acked, retried } = execQueue("naelao-channel-sessions", [{ type: "inbound_channel" }, { type: "mystery" }]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await handleWorkerQueue(batch, {} as never);
    log.mockRestore();
    expect(acked).toEqual([]);
    expect(retried).toEqual([0, 1]);
  });
});

// ── billing-events ────────────────────────────────────────────────────────────────────────────────────
describe("billing-events queue: `meter` producers <-> billing queue consumer", () => {
  const src = read("workers/billing/src/index.ts");
  const sends = [...src.matchAll(/BILLING_EVENTS\.send\(\{/g)].map((m) => (m.index as number) + m[0].length - 1);
  const consumerCases = [...src.slice(src.indexOf("async function handleQueue")).matchAll(/case "([a-z_]+)":/g)].map((m) => m[1] as string);
  // The consumer reads these from the message (managed-service dedupe + the metering-intent log line).
  const READ = ["type", "org_id", "event_type", "quantity", "event_id"];

  it("finds the three direct producers and the consumer's cases", () => {
    expect(sends).toHaveLength(3);
    expect(consumerCases.sort()).toEqual(["dunning", "meter"]);
  });

  it("every direct producer sends type `meter` plus every field the consumer reads", () => {
    for (const at of sends) {
      const keys = objectLiteralKeys(src, at);
      expect(keys, `send at offset ${at}`).toEqual(expect.arrayContaining(READ));
      expect(/type:\s*"([a-z_]+)"/.exec(balancedGroup(src, at))?.[1]).toBe("meter");
    }
  });

  it("the managed-service outbox dispatcher forwards only `meter` payloads whose event_id/org_id match its row", () => {
    expect(src).toContain('payload.type !== "meter" || payload.event_id !== row.event_id || payload.org_id !== row.org_id');
  });

  // The managed-service outbox row is written by SQL `json_object(...)` in the settle route (no TypeScript object to
  // type-check), so compare its key list with what the consumer reads and the dispatcher validates.
  it("the settle route's outbox json_object carries type `meter` and every field the consumer reads", () => {
    const at = src.indexOf("INSERT OR IGNORE INTO managed_service_meter_outbox");
    expect(at).toBeGreaterThan(-1);
    const json = /json_object\(([\s\S]*?)\),'pending'/.exec(src.slice(at))?.[1] ?? "";
    const keys = [...json.matchAll(/'([a-z_]+)',/g)].map((m) => m[1] as string);
    expect(keys[0]).toBe("type");
    expect(json).toContain("'type','meter'");
    expect(keys).toEqual(expect.arrayContaining(READ));
    expect(src).toContain("const eventId=`managed-service:${orgId}:${body.reservation_id}`");
  });

  it("the real consumer acks `meter` and valid `dunning`, and retries unknown types to the DLQ", async () => {
    const dunningSent: unknown[] = [];
    const meterDeliveries = new Set<string>();
    const env = {
      DUNNING_EVENTS: { send: async (m: unknown) => { dunningSent.push(m); } },
      PLATFORM_DB: {
        prepare(sql: string) {
          let values: unknown[] = [];
          const statement = {
            bind(...args: unknown[]) { values = args; return statement; },
            async first() { return sql.includes("FROM usage_events") ? { present: 1 } : null; },
            async run() {
              if (sql.includes("INSERT OR IGNORE INTO managed_service_meter_deliveries")) {
                const eventId = String(values[0]);
                const before = meterDeliveries.size;
                meterDeliveries.add(eventId);
                return { meta: { changes: meterDeliveries.size - before } };
              }
              return { meta: { changes: 1 } };
            },
          };
          return statement;
        },
      },
    };
    const dunning = {
      type: "dunning", version: 1, workflow_id: `dunning-${"a".repeat(64)}`, provider: "lemon_squeezy", subscriptionId: "sub_1",
      providerEventId: "evt_1", providerUpdatedAt: null, scope: "platform_subscription", orgId: "org_1",
    };
    const meter = { type: "meter", org_id: "org_1", space_id: "sp1", event_type: "llm_tokens", quantity: 5, event_id: "evt-1", schema_version: 2 };
    const { batch, acked, retried } = execQueue("naelao-billing-events", [meter, { ...meter }, dunning, { type: "invoice.paid" }, { ...dunning, workflow_id: "bad" }]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await (billingWorker as unknown as { queue: (b: unknown, e: unknown) => Promise<void> }).queue(batch, env);
    log.mockRestore(); warn.mockRestore(); error.mockRestore();
    expect(acked).toEqual([0, 1, 2]);
    expect(retried).toEqual([3, 4]);
    expect(dunningSent).toEqual([dunning]);
    expect([...meterDeliveries]).toEqual(["evt-1"]);
  });
});

// ── analytics ─────────────────────────────────────────────────────────────────────────────────────────
describe("analytics queue: workflows ANALYTICS_QUEUE producer <-> analytics consumer", () => {
  const producer = read("workers/workflows/src/workflows/DataErasureWorkflow.ts");
  const events = read("workers/analytics/src/events.ts");
  const at = producer.indexOf("ANALYTICS_QUEUE.send(") + "ANALYTICS_QUEUE.send(".length;
  const keys = objectLiteralKeys(producer, at);
  const declared = typeLiteralKeys(events, events.indexOf("export interface AnalyticsEvent"));
  const eventTypes = [...(/export type EventType =([\s\S]*?);/.exec(events)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string);

  it("only sends AnalyticsEvent fields, and an eventType in the EventType union", () => {
    expect(keys.length).toBeGreaterThan(1);
    expect(keys.filter((k) => !declared.includes(k))).toEqual([]);
    const eventType = /eventType:\s*"([a-z_]+)"/.exec(balancedGroup(producer, at))?.[1] as string;
    expect(eventTypes).toContain(eventType);
    expect(keys).toEqual(expect.arrayContaining(["eventType", "tenantId"]));
  });

  it("the real consumer writes the producer's `user_erased` message to Analytics Engine (index1 = eventType, index2 = tenantId)", async () => {
    const message = { eventType: "user_erased", tenantId: "org_1", metadata: { erasedAt: new Date().toISOString(), reason: "gdpr" } };
    const points: Array<{ indexes: string[]; blobs: string[] }> = [];
    const { batch, acked, retried } = execQueue("naelao-analytics", [message, { tenantId: "org_1" }]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await analyticsQueue(batch, { ANALYTICS: { writeDataPoint: (p: never) => points.push(p) } } as never);
    warn.mockRestore();
    expect(acked).toEqual([0]);
    expect(retried).toEqual([1]);
    expect(points).toHaveLength(1);
    expect(points[0]?.indexes.slice(0, 2)).toEqual(["user_erased", "org_1"]);
    expect(points[0]?.blobs[4]).toContain("erasedAt");
  });

  it("metadata values stay strings (AnalyticsEvent.metadata is Record<string,string>)", () => {
    const body = balancedGroup(producer, producer.indexOf("metadata:", at));
    expect(body).toMatch(/erasedAt:\s*completedAt/);
    expect(body).toMatch(/reason:\s*params\.reason\.slice\(0, 500\)/);
  });
});

// ── queue topology (docs/quality/inventory/queues.json) ───────────────────────────────────────────────
describe("queue topology: every produced queue has a consumer; dead-letter queues are drained", () => {
  const rows = JSON.parse(read("docs/quality/inventory/queues.json")).queues as Array<{ queue: string; role: string; worker: string; scope: string; dead_letter_queue?: string | null }>;
  const consumed = new Set(rows.filter((r) => r.role === "consumer").map((r) => r.queue));

  it("every produced queue name has a consumer", () => {
    expect([...new Set(rows.filter((r) => r.role === "producer" && !consumed.has(r.queue)).map((r) => r.queue))]).toEqual([]);
  });

  it("routes every dead-letter queue to a consumed, environment-scoped admin queue", () => {
    const dlqs = [...new Set(rows.map((r) => r.dead_letter_queue).filter((d): d is string => Boolean(d)))];
    expect(dlqs.filter((d) => !consumed.has(d))).toEqual([]);
    const adminQueues = rows.filter((r) => r.worker === "admin" && r.role === "consumer").map((r) => r.queue);
    expect(adminQueues.sort()).toEqual(["naelao-dlq", "naelao-dlq-production", "naelao-dlq-staging"]);
    // Notifications intentionally consumes its own scoped DLQs; every other producer uses the
    // generic admin consumer for its Wrangler environment.
    expect(dlqs.filter((d) => d.startsWith("naelao-dlq-") || d === "naelao-dlq").sort()).toEqual(adminQueues.sort());
  });

  it("the production channel-sessions consumer routes to the production admin DLQ", () => {
    const prod = rows.find((r) => r.queue === "naelao-channel-sessions-production" && r.role === "consumer");
    expect(prod?.dead_letter_queue).toBe("naelao-dlq-production");
  });

  it("threads has no unused SESSIONS_QUEUE producer binding", () => {
    const sources = read("workers/threads/wrangler.toml");
    expect(sources).not.toContain('binding = "SESSIONS_QUEUE"');
    expect(read("workers/threads/src/index.ts")).not.toContain("SESSIONS_QUEUE");
  });
});
