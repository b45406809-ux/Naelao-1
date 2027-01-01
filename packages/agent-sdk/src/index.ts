export { createScratchpadKey, sealScratchpad, openScratchpad, parseScratchpadCiphertext, MAX_SCRATCHPAD_PLAINTEXT_BYTES } from "./scratchpad.js";
export { estimateTextTokens, validProviderUsage, MAX_PROVIDER_USAGE_TOKENS } from "./token-accounting.js";
export { WIDGET_EVENT_TYPES, validateWidgetHostEvent, validateExtensionWidgetView, widgetSubscriptionAllows, type WidgetEventType, type WidgetHostEvent, type ExtensionWidgetView, type ExtensionWidgetItemStatus } from "./widget-events.js";
// Builder-facing SDK for programmatic Space/session access and agent tool building

import type {
  ApiResult,
  Bot,
  Chat,
  GroupMemberSummary,
  Message,
  NaelaoClient,
  Session,
  Space,
} from "@naelao/client-sdk";
export type { Space, Session, Message, ApiResult, Bot, Chat, GroupMemberSummary };
export { askedFactTokens, meaningfulFactTokens, memoryTokens, projectFactRelevance } from "./project-fact-relevance.js";
export { toNormalizedInboundMessage, type InboundEnvelopeInput, type NormalizedInboundMessage } from "./channel-envelope.js";
export { validateVoiceChannelResponse, type VoiceChannelAction, type VoiceChannelResponse, type VoiceChannelResponseV1, type VoiceChannelEventPayload, type VoiceChannelEventType, type VoiceChannelEventV1 } from "./voice-channel.js";
export { validateMachineApps, validateMachineHardware, machineProofBytes, tunnelHash, verifyMachineProof,
  type MachineAppObservation, type MachineHardware, type MachineProof } from "./tunnel-protocol.js";
export { validateVoiceExtensionStreamEvent, validateVoiceExtensionStreamResponse,
  type VoiceExtensionStreamEventV1, type VoiceExtensionStreamActionV1, type VoiceExtensionStreamResponseV1 } from "./voice-stream.js";
export { resolveConnectorProvider, pinConnectorProvider, type ConnectorProvider, type ConnectorProviderChoice, type ConnectorProviderPreference, type ConnectorProviderRegistry } from "./connector-provider.js";
export { presentAutonomyPolicy, type AutonomyLevel, type AutonomyPresentation, type StoredApprovalMode, type StoredAutonomyPolicy } from "./autonomy-policy.js";
export { SPACE_COORDINATION_DISCLOSURE_V1, validateSpaceCoordinationDraft, createSpaceCoordinationClient,
  type SpaceCoordinationDraftV1, type SpaceCoordinationEntryV1, type SpaceCoordinationDisclosureV1,
  type SpaceCoordinationPageV1, type SpaceCoordinationClientOptions } from "./space-coordination.js";
export { spaceCoordinationDisclosureV2, validateSpaceCoordinationDraftV2, createSpaceCoordinationClientV2,
  createSpaceCoordinationProposalClient, validateSpaceCoordinationSingletonKeys,
  type SpaceCoordinationAudienceV2, type SpaceCoordinationDraftV2, type SpaceCoordinationEntryV2,
  type SpaceCoordinationDisclosureV2, type SpaceCoordinationPageV2, type SpaceCoordinationAuditEventV2,
  type SpaceCoordinationAuditHistoryPageV2, type SpaceCoordinationPolicyV2, type SpaceCoordinationPolicyEventV2,
  type SpaceCoordinationPolicyHistoryPageV2, type SpaceCoordinationUseRequest,
  type SpaceCoordinationSingletonPolicy, type SpaceCoordinationSingletonPolicyEvent, type SpaceCoordinationSingletonPolicyHistory,
  type SpaceCoordinationUseRequestPage, type SpaceCoordinationUseRequestResolution,
  type SpaceCoordinationUseRequestStatus, type SpaceCoordinationProposalStatus,
  type SpaceCoordinationProposalAction, type SpaceCoordinationPublicationProposal,
  type SpaceCoordinationPublicationProposalPage } from "./space-coordination.js";

// ── Agent tool definition ────────────────────────────────────────────────────

export interface AgentTool<
  TInput = Record<string, unknown>,
  TOutput = unknown,
> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  handler: (input: TInput, context: ToolContext) => Promise<TOutput>;
}

export interface ToolContext {
  tenantId: string;
  spaceId: string;
  sessionId: string;
  traceId: string;
  env: Record<string, string>;
}

export interface JsonSchema {
  type: "object";
  properties: Record<
    string,
    {
      type: "string" | "number" | "boolean" | "array" | "object";
      description?: string;
      enum?: unknown[];
      items?: JsonSchema;
    }
  >;
  required?: string[];
  description?: string;
}

// ── Space SDK — higher-level wrapper around NaelaoClient ────────────────────

export class SpaceSDK {
  constructor(
    private readonly client: NaelaoClient,
    private readonly spaceId: string
  ) {}

  async createSession(endUserId?: string): Promise<Session> {
    const result = await this.client.sessions.create(
      this.spaceId,
      endUserId ? { end_user_id: endUserId } : {}
    );
    if ("error" in result) throw new Error(result.error.message);
    return result.data;
  }

  async sendMessage(sessionId: string, content: string): Promise<Message> {
    const result = await this.client.messages.send(
      this.spaceId,
      sessionId,
      content
    );
    if ("error" in result) throw new Error(result.error.message);
    return result.data;
  }

  async getMessages(sessionId: string): Promise<Message[]> {
    const result = await this.client.messages.list(this.spaceId, sessionId);
    if ("error" in result) throw new Error(result.error.message);
    return result.data;
  }

  // Convenience: one-shot question → answer
  async ask(question: string, endUserId?: string): Promise<string> {
    const session = await this.createSession(endUserId);
    const message = await this.sendMessage(session.id, question);
    return message.content;
  }
}

// ── Tool builder ─────────────────────────────────────────────────────────────

export function defineTool<TInput = Record<string, unknown>, TOutput = unknown>(
  tool: AgentTool<TInput, TOutput>
): AgentTool<TInput, TOutput> {
  return tool;
}

// Convert AgentTool to the wire format expected by the platform's tool registry
export function toolToRegistryFormat(
  tool: AgentTool,
  spaceId: string,
  tenantId: string
) {
  return {
    space_id: spaceId,
    tenant_id: tenantId,
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    tool_type: "code" as const,
    config: { type: "code" as const },
    requires_confirmation: false,
    enabled: true,
  };
}

// ── Agent loop helper ─────────────────────────────────────────────────────────

export interface AgentRunOptions {
  maxSteps?: number;
  onStep?: (step: AgentStep) => void;
  tools?: AgentTool[];
}

export interface AgentStep {
  step: number;
  action?: { tool: string; input: unknown };
  observation?: unknown;
  thinking?: string;
}

// Execute registered tools when the agent calls them
export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  tools: AgentTool[],
  context: ToolContext
): Promise<unknown> {
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) throw new Error(`Unknown tool: ${toolName}`);
  return tool.handler(input, context);
}

// Create a SpaceSDK instance
export function createSpaceSDK(
  client: NaelaoClient,
  spaceId: string
): SpaceSDK {
  return new SpaceSDK(client, spaceId);
}

// Launchpad is the platform's single SpaceType. These runtime primitives are deliberately
// exported from the SDK rather than a SpaceType-specific package so authored scripts and the
// Launchpad shell use the exact same contracts as the workers.
export * from "./launchpad-runtime.js";
export * from "./canvas-runtime.js";
export * from "./document-node.js";
export * from "./document-processing.js";
export * from "./workflow-taxonomy.js";
export * from "./browser-runtime.js";
export * from "./assistant-channels.js";
export * from "./extensions.js";
export * from "./project-install-rules.js";
export * from "./extension-timers.js";
export * from "./group-extension-client.js";
export * from "./extension-publisher-signatures.js";
export * from "./types.js";
export * from "./display-mode.js";
export * from "./mode-dispatch.js";
export * from "./cockpit-promotion.js";
export * from "./runtime-context.js";
export * from "./code-mode.js";
export * from "./avos-features.js";
export * from "./artifact-client.js";
export * from "./widgets.js";
export * from "./subagent-context.js";
export * from "./receipt-card.js";
export * from "./customer-bot-context.js";
export * from "./blueprint.js";
export * from "./blueprint-business-roles.js";
export * from "./blueprint-subspace-roles.js";
export * from "./blueprint-resource-requirements.js";
export * from "./template-project-runtime.js";
export * from "./template-stt.js";
export * from "./blueprint-setup-fields.js";
export * from "./recipes.js";
export * from "./no-code-subagent.js";
export * from "./project-kinds.js";
export * from "./project-templates.js";
export * from "./dogfood-extensions/index.js";
export * from "./fast-decision.js";
export * from "./templates/agent-skill-md.js";
export * from "./blueprint-seed-facts.js";
export * from "./blueprint-workflows.js";
export * from "./templates/foundry-space.js";
export * from "./tunnel-protocol.js";
export { parseArtifactLinters, lintArtifact, type ArtifactLinterSpec, type ArtifactDiagnostic } from "./artifact-linters.js";

export * from "./templates/reference-spaces.js";
export * from "./templates/built-in.js";
export * from "./templates/commercial-cleaning-space.js";
export * from "./templates/corporate-recovery-claims.js";
export { FOUNDRY_SPACE_TEMPLATE } from "./templates/foundry-space.js";
export * from "./package-inspection.js";

export { DEFAULT_ASSISTANT_VOICE, validateAssistantVoicePatch, resolveAssistantVoice, createAssistantVoiceClient } from "./assistant-voice.js";
export type { ModelClass, WorkerExecutionKind, WorkerExecutionPolicy, AssistantVoicePreferences, AssistantVoiceSettings, VoiceProfile, VoiceCapability } from "./assistant-voice.js";
export { ASSISTANT_VOICE_CATALOG, ASSISTANT_VOICE_CATALOG_RESEARCH, approvedAssistantVoice, resolveAssistantVoiceProfile } from "./assistant-voice-catalog.js";
export type { ApprovedAssistantVoice } from "./assistant-voice-catalog.js";
export * from "./execution-environments.js";
export * from "./generative-ui.js";
export * from "./ag-ui.js";
export * from "./app-tools.js";
export * from "./mention-parser.js";
export * from "./extension-access.js";
export * from "./extension-forms.js";
export * from "./extension-site.js";
export { COURSE_BUSINESS_EXTENSIONS } from "./dogfood-extensions/courses.js";
export * from "./blueprint-patterns.js";
