// Who a saved draft goes to and what it says, for the approval that sends it.
import { callAssistantCommunication } from "./prebuilt/assistant-mail.js";
import type { ScriptEngineEnv } from "./types.js";

export async function draftShown(env: ScriptEngineEnv, operation: "mail.send" | "phone.send", id: string): Promise<Record<string, unknown>> {
  const ctx = { env, run: async () => { throw new Error("unavailable"); } };
  try {
    if (operation === "mail.send") {
      const found = await callAssistantCommunication(ctx, "message", { id }) as { message?: Record<string, unknown>; body?: Record<string, unknown> };
      return { to: found.message?.recipient, subject: found.body?.subject ?? found.message?.subject, message: found.body?.text };
    }
    const found = await callAssistantCommunication(ctx, "phone-actions", { id }) as { data?: Array<Record<string, unknown>> };
    const draft = found.data?.find((item) => item.id === id);
    return draft ? { to: draft.recipient, kind: draft.kind, message: draft.text, ...(draft.dtmf ? { keys: draft.dtmf } : {}) } : {};
  } catch {
    // A draft that cannot be read cannot be sent either; the send says why.
    return {};
  }
}
