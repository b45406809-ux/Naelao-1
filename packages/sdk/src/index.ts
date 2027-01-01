import type { RuntimeScope } from "@naelao/agent-sdk";

export * from "@naelao/agent-sdk";
export { defineChannelAdapter } from "./channel.js";
export type { ChannelAdapter, ChannelContract, ChannelOnlyExtensionContext, ChannelHandlerModule } from "./channel.js";
export { createCanvasGadgetClient } from "./canvas.js";
export type { CanvasGadgetClient, CanvasGadgetClientOptions, CanvasCollaborationPage, CanvasCollaborationEvent, CanvasGadgetActionAuditPage } from "./canvas.js";
export { compileWorkflowPlan, createWorkflowExtensionRelease, resolveWorkflowPlanReferences } from "./workflow.js";
export type { WorkflowPlan, WorkflowPlanStep, CompiledWorkflowPlan } from "./workflow.js";
export { createContractTestHarness, runMockWorkflowPlan } from "./testing.js";
export type { MockWorkflowTestInput } from "./testing.js";

export interface SdkContext {
  readonly spaceId: string;
  readonly projectId?: string;
  readonly extensionId: string;
  readonly scope: RuntimeScope;
}

export function createSdkContext(input: SdkContext): SdkContext {
  if (!input.spaceId || !input.extensionId) throw new Error("sdk_context_identity_required");
  return Object.freeze({ ...input });
}
export { inspectExtensionPackage } from "./package.js";
export type { ExtensionPackageDraft, PackageInspection } from "./package.js";
export { checkProjectExtension, signProjectExtension } from "./install.js";
export type { ProjectExtensionPackage, ProjectExtensionCheck } from "./install.js";
export { runWorkflowOffline } from "./offline.js";
export type { OfflineWorkflowInput, OfflineStep } from "./offline.js";
