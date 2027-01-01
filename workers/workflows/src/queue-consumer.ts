import { errorLabel } from "@naelao/http";
import type { Env } from "./env.js";
import { storeDeadLetter } from "./dead-letter.js";
import { isDunningEventMessage } from "@naelao/types";
import { EventsQueueMessageSchema } from "@naelao/types/contracts";
import { entryTrace, runWithTrace } from "../../../packages/tracing/src/index.js";

interface QueueMessage {
  type: string;
  [key: string]: unknown;
}

async function createWorkflowOnce(
  workflow: Env["SPACE_PROVISIONING"],
  id: string,
  params: Record<string, unknown>
): Promise<void> {
  try {
    await workflow.create({ id, params });
  } catch (createError) {
    // Queue delivery is at least once. If create succeeded but its response or our later
    // acknowledgement was lost, the same message is redelivered and create reports a conflict.
    // Confirm the deterministic instance exists before treating that redelivery as handled.
    try {
      const instance = await workflow.get(id);
      if (!instance) throw createError;
    } catch {
      throw createError;
    }
  }
}

export async function queue(
  batch: MessageBatch<QueueMessage>,
  env: Env
): Promise<void> {
  for (const message of batch.messages) await runWithTrace(entryTrace(message.body), async () => {
    if (batch.queue?.startsWith("naelao-dlq")) return storeDeadLetter(message, env);
    const body = message.body;
    try {
      // Lifecycle notifications have always been acknowledged without a side effect. Preserve
      // that contract even for older minimal payloads emitted before every field was standardized.
      if (body.type === "space.provisioned" || body.type === "org.erased") {
        console.info(`[queue] informational event ${body.type} acknowledged`);
        message.ack();
        return;
      }

      const parsed = EventsQueueMessageSchema.safeParse(body);
      if (!parsed.success) {
        // Keep unknown and malformed events on the configured DLQ path. This schema is shared
        // with producers; validation here prevents known event variants from drifting silently.
        console.warn(`[queue] invalid or unknown event type: ${String(body.type)} — retrying to configured DLQ`);
        message.retry();
        return;
      }
      // The schema drops unknown keys; the workflow keeps the message's trace.
      const { trace_id: traceId } = body as { trace_id?: string };
      const event = traceId ? { ...parsed.data, trace_id: traceId } : parsed.data;

      switch (event.type) {
        case "space.provision":
          await createWorkflowOnce(env.SPACE_PROVISIONING, message.id, event);
          message.ack();
          break;

        case "data.erasure":
          await createWorkflowOnce(env.DATA_ERASURE, message.id, event);
          message.ack();
          break;

        case "kb.ingest":
          const activeSpace = await env.PLATFORM_DB.prepare(
            `SELECT s.id FROM spaces s JOIN orgs o ON o.id = s.tenant_id AND o.status = 'active'
             WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'`,
          ).bind(event.spaceId, event.tenantId).first<{ id: string }>();
          if (!activeSpace) {
            console.warn(`[queue] dropping stale KB ingestion for inactive tenant/space ${event.tenantId}/${event.spaceId}`);
            message.ack();
            break;
          }
          // The same document can be re-dispatched after an ambiguous queue acknowledgement.
          // A deterministic document ID makes both original and retry messages converge on one
          // durable Workflow instance instead of starting duplicate indexing and usage work.
          await createWorkflowOnce(env.KB_INGESTION, event.docId, event);
          message.ack();
          break;

        case "dunning": {
          if (!isDunningEventMessage(event)) {
            throw new Error("dunning requires a stable subscription event identity");
          }
          await createWorkflowOnce(env.DUNNING, event.workflow_id, event);
          message.ack();
          break;
        }

        // These variants are fast-pathed above to preserve the historical unconditional ack.
        // Keep them in the discriminant switch so the contract stays exhaustive across the union.
        case "space.provisioned":
        case "org.erased":
          console.info(`[queue] informational event ${event.type} acknowledged`);
          message.ack();
          break;

      }
    } catch (err) {
      console.error(`[queue] error processing message ${message.id} type=${body.type}:`, errorLabel(err));
      message.retry();
    }
  });
}
