import type { ChannelIngressQueueMessage } from "./ingress-queue.js";

export interface SessionQueueMessage {
  type: "inbound_channel";
  channel_type: string;
  space_id: string;
  tenant_id: string;
  project_id?: string;
  end_user_id: string;
  content: string;
  metadata: Record<string, unknown>;
  /** Correlation id of the request that produced this message (NQA07); consumers log it. */
  request_id?: string;
}

export interface SpaceTriggerQueueMessage {
  type: "space_trigger";
  spaceId: string;
  projectId: string;
  tenantId: string;
  message: string;
  request_id?: string;
}
export interface ProviderEventReferenceQueueMessage {
  type:"provider_event_reference";
  tenantId:string;
  spaceId:string;
  projectId?:string;
  agentId:string;
  connectionId:string;
  accountId:string;
  subscriptionId:string;
  eventId:string;
  deliveryId:string;
  serviceId:string;
  eventType:string;
  threadRef:string;
  dataRef:string;
  request_id?:string;
}

export type ChannelSessionQueueMessage =
  | SessionQueueMessage
  | SpaceTriggerQueueMessage
  | ProviderEventReferenceQueueMessage
  | ChannelIngressQueueMessage;

export interface QueueMessageLike {
  id: string;
  body: unknown;
  ack(): void;
  attempts?: number;
  retry(options?: { delaySeconds: number }): void;
}

export interface ChannelSessionQueueDeps {
  process(
    message: ChannelSessionQueueMessage,
    queueMessageId: string
  ): Promise<void>;
  logError(message: string, error: unknown): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isChannelSessionQueueMessage(
  value: unknown
): value is ChannelSessionQueueMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  if (value.type === "inbound_channel") {
    return (
      typeof value.channel_type === "string" &&
      value.channel_type.length <= 40 &&
      typeof value.space_id === "string" &&
      value.space_id.length > 0 &&
      value.space_id.length <= 160 &&
      typeof value.tenant_id === "string" &&
      value.tenant_id.length > 0 &&
      value.tenant_id.length <= 160 &&
      (value.project_id === undefined || (typeof value.project_id === "string" && value.project_id.length > 0 && value.project_id.length <= 160)) &&
      typeof value.end_user_id === "string" &&
      value.end_user_id.length > 0 &&
      value.end_user_id.length <= 320 &&
      typeof value.content === "string" &&
      new TextEncoder().encode(value.content).byteLength <= 100_000 &&
      isRecord(value.metadata) &&
      new TextEncoder().encode(JSON.stringify(value.metadata)).byteLength <=
        16_384
    );
  }
  if (value.type === "space_trigger") {
    return (
      typeof value.spaceId === "string" &&
      value.spaceId.length > 0 &&
      value.spaceId.length <= 160 &&
      typeof value.projectId === "string" &&
      value.projectId.length > 0 &&
      value.projectId.length <= 160 &&
      typeof value.tenantId === "string" &&
      value.tenantId.length > 0 &&
      value.tenantId.length <= 160 &&
      typeof value.message === "string" &&
      value.message.length > 0 &&
      value.message.length <= 10_000
    );
  }
  if (value.type === "channel_ingress") {
    return typeof value.channel === "string" && /^[a-z]{1,20}$/.test(value.channel)
      && typeof value.spaceId === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value.spaceId)
      && (value.stored === undefined
        ? typeof value.objectKey === "string" && value.objectKey.startsWith(`spaces/${value.spaceId}/channel-ingress/`)
        : value.spaceId === "platform" && typeof (value.stored as { rawBody?: unknown }).rawBody === "string"
          && typeof (value.stored as { headers?: unknown }).headers === "object");
  }
  if(value.type==="provider_event_reference")return !["body","content","text","html","attachments","raw"].some(key=>key in value)&&["tenantId","spaceId","agentId","connectionId","accountId","subscriptionId","eventId","deliveryId","serviceId","eventType","threadRef","dataRef"].every(key=>typeof value[key]==="string"&&(value[key] as string).length>0&&(value[key] as string).length<=1024)&&(value.projectId===undefined||(typeof value.projectId==="string"&&value.projectId.length<=160));
  return false;
}

/** The queue allows 10 retries for a customer's channel message (D12.M1.2). Every other message type is still
 *  worked at most this many times; after that it only walks on to the dead-letter queue. */
const OTHER_MESSAGE_ATTEMPTS = 4;

export async function handleChannelSessionQueue(
  messages: readonly QueueMessageLike[],
  deps: ChannelSessionQueueDeps
): Promise<void> {
  for (const message of messages) {
    if (!isChannelSessionQueueMessage(message.body)) {
      deps.logError(
        "[channel-sessions] invalid queue message — retrying to configured DLQ",
        new Error("invalid_message")
      );
      message.retry();
      continue;
    }
    if (message.body.type !== "channel_ingress" && (message.attempts ?? 1) > OTHER_MESSAGE_ATTEMPTS) {
      message.retry();
      continue;
    }
    try {
      await deps.process(message.body, message.id);
      message.ack();
    } catch (error) {
      deps.logError(
        `[channel-sessions] dispatch failed type=${message.body.type}${message.body.request_id ? ` request_id=${message.body.request_id}` : ""}`,
        error
      );
      // A stored channel message waits longer each time (30 s, 2 min, then every 8 min), so an outage of about an hour does not use up its retries.
      if (message.body.type === "channel_ingress") message.retry({ delaySeconds: 30 * 4 ** Math.min(2, (message.attempts ?? 1) - 1) });
      else message.retry();
    }
  }
}
