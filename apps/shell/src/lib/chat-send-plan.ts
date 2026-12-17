import { botShouldAnswer, type ChatKind } from "@/lib/chat-kinds";

// D22.W8: pure decisions behind Chat.tsx send(). The component keeps the state updates and the API calls;
// these functions decide what to send and what to show. Behaviour matches the inline code they replaced.

/** True when send() must do nothing: no text, no attachment and no inspected element, or a run is already in flight. */
export function isSendBlocked(input: { trimmed: string; uploadCount: number; hasInspectedElement: boolean; isLoading: boolean }): boolean {
  return (!input.trimmed && input.uploadCount === 0 && !input.hasInspectedElement) || input.isLoading;
}

/** The goal text the agent receives: attachments are listed under the session's upload prefix, and an inspected element is described in words. */
export function buildRunGoal(input: {
  trimmed: string;
  sid: string;
  uploadNames: readonly string[];
  inspectedElement: { tag: string; selector: string; text?: string | null } | null;
}): string {
  let goal = input.uploadNames.length > 0
    ? `Attached files (in the workspace, read with r2-workspace.read_file): ${input.uploadNames.map((name) => `uploads/${input.sid}/${name}`).join(", ")}\n\n${input.trimmed}`
    : input.trimmed;
  if (input.inspectedElement) {
    const { tag, selector, text } = input.inspectedElement;
    goal = `Referring to this element in the preview: <${tag}> matching "${selector}"${text ? ` with text "${text}"` : ""}.\n\n${goal}`;
  }
  return goal;
}

/** Options sent with the run. The model is sent only when the person chose it explicitly; the server otherwise uses the bot's configured model. */
export function buildRunOptions(input: {
  modelIsExplicit: boolean;
  selectedModel: string;
  selectedEffort: string;
  selectedSpeed: string;
  selectedReasoningLevel?: string | null;
  selectedAgentId?: string | null;
  projectId?: string | undefined;
  uploadNames: readonly string[];
}) {
  return {
    ...(input.modelIsExplicit ? { model: input.selectedModel } : {}),
    effort: input.selectedEffort,
    speed: input.selectedSpeed,
    ...(input.selectedReasoningLevel ? { reasoningEffort: input.selectedReasoningLevel } : {}),
    ...(input.selectedAgentId ? { agentDefinitionId: input.selectedAgentId } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.uploadNames.length ? { uploadNames: [...input.uploadNames] } : {}),
  };
}

/** Whether a group message is only posted to the people in the group (no bot run): a group with other people and no bot mention. */
export function shouldPostToGroupOnly(input: {
  threadChatKind: ChatKind | string | null | undefined;
  trimmed: string;
  uploadCount: number;
  hasInspectedElement: boolean;
  senderId: string;
  mentionNames: readonly string[];
  history: ReadonlyArray<{ role: string; author_type?: string | null; author_id?: string | null }>;
}): boolean {
  return input.threadChatKind === "group" && Boolean(input.trimmed) && input.uploadCount === 0 && !input.hasInspectedElement &&
    !botShouldAnswer({ kind: "group", text: input.trimmed, mentionNames: [...input.mentionNames], senderId: input.senderId, history: [...input.history] });
}

/** Notice shown after a message is posted to a group without running the bot. */
export function groupOnlyNotice(mentionNames: readonly string[]): string {
  return `Sent to the group. Mention @${mentionNames[mentionNames.length - 1] ?? "bot"} to get a reply from the bot.`;
}

/** Notice or error after a group @mention dispatch, from the replies the dispatched bots gave. */
export function groupMentionOutcome(dispatched: ReadonlyArray<{ final_answer?: string | null }>): { notice: string | null; error: string | null } {
  if (dispatched.length === 0) return { notice: "Message posted. No bot was available to answer it.", error: null };
  if (dispatched.every((run) => !run.final_answer)) {
    return { notice: null, error: "Message posted, but no bot returned a reply. Check approvals or try again." };
  }
  if (dispatched.some((run) => !run.final_answer)) return { notice: "Some bots could not reply to this message.", error: null };
  return { notice: null, error: null };
}
