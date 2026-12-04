import type { GroupMemberSummary, Message } from "@naelao/client-sdk";

export type GroupExtensionCapability = "group.read" | "group.post" | "group.members";

/** Host-resolved, short-lived scope for one extension capability invocation. Values come from
 * the installation and live group membership, never from extension input. It contains no owner
 * user ID, credentials, private workspace path, or private conversation reference. */
export interface GroupExtensionInvocationContext {
  tenant_id: string;
  space_id: string;
  group_thread_id: string;
  session_id: string;
  bot_id: string;
  installation_id: string;
  extension_id: string;
  installation_generation: number;
  role: "host" | "guest";
  accepted_preset: "read_only" | "shared_files" | "edit_named_target" | "full" | null;
  capability: GroupExtensionCapability;
}

/** The host binds each method to an installation and resolves authority again before execution.
 * Extension code receives only operations, never a general client or caller-selectable IDs. */
export interface GroupExtensionHostAdapter {
  read(stepKey: string): Promise<Message[]>;
  post(stepKey: string, content: string): Promise<Message>;
  members(stepKey: string): Promise<GroupMemberSummary[]>;
}

export interface GroupExtensionClient {
  read(stepKey: string): Promise<Message[]>;
  post(stepKey: string, content: string): Promise<Message>;
  members(stepKey: string): Promise<GroupMemberSummary[]>;
}

/** Create the intentionally narrow group API made available to a hosted extension invocation. */
export function createGroupExtensionClient(host: GroupExtensionHostAdapter): GroupExtensionClient {
  const validateStepKey = (stepKey: string): void => {
    if (typeof stepKey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(stepKey)) throw new Error("group_step_key_invalid");
  };
  return Object.freeze({
    read: (stepKey: string) => { validateStepKey(stepKey); return host.read(stepKey); },
    post: (stepKey: string, content: string) => {
      validateStepKey(stepKey);
      if (typeof content !== "string" || !content.trim()) throw new Error("group_message_content_required");
      if (new TextEncoder().encode(content).byteLength > 1_000_000) throw new Error("group_message_too_large");
      return host.post(stepKey, content);
    },
    members: (stepKey: string) => { validateStepKey(stepKey); return host.members(stepKey); },
  });
}
