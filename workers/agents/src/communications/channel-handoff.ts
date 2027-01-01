import { errorLabel } from "@naelao/http";
import { moderateOutboundText } from "@naelao/moderation";

/** D12.M9.5: a session that needs the owner hands the job to their channel chat, which writes to them there. */
export interface ChannelHandoff { channel: string; message: string; sourceSessionId?: string | undefined }

export function handoffGoal(input: ChannelHandoff): string {
  return `Another of your sessions needs you to tell the person something on ${input.channel}. This is not a message from them.\n`
    + `What to tell them: ${input.message}\n`
    + (input.sourceSessionId
      ? `It came from session ${input.sourceSessionId}. If you need more than this, read it with conversation.read {"session_id":"${input.sourceSessionId}"}.\n`
      : "")
    + "Your final answer is delivered to them there exactly as written. Write only the message to them, and do not send it with a tool.";
}

/** Added to the channel chat's next runs so a reply can be understood. */
export function handoffFollowUp(sourceSessionId: string): string {
  return `\n\nYour last unprompted message to them relayed session ${sourceSessionId}. If their message is about it, read it with conversation.read.`;
}

export const clipChannelText = (text: string): string => text.length > 3500 ? `${text.slice(0, 3500)}…` : text;

export interface ChannelHandoffPorts {
  run(goal: string): Promise<{ output: string; status: number }>;
  send(text: string): Promise<boolean>;
  /** Put a message the run did not write into the chat's history. */
  record(text: string): Promise<void>;
  finish(status: "delivered" | "held"): Promise<void>;
}

/** The owner is told even when the chat's run cannot: the original words are sent instead. */
export async function runChannelHandoff(ports: ChannelHandoffPorts, input: ChannelHandoff): Promise<void> {
  let output = "";
  try { output = (await ports.run(handoffGoal(input))).output.trim(); }
  catch (error) { console.error("[channels] hand-off run failed:", errorLabel(error)); }
  const written = output && moderateOutboundText(output).allowed ? clipChannelText(output) : "";
  if (!written) await ports.record(input.message).catch(() => {});
  let sent = false;
  try { sent = await ports.send(written || input.message); } catch { /* an unconfirmed send is held, never repeated */ }
  await ports.finish(sent ? "delivered" : "held");
}
