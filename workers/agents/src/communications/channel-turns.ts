import { errorLabel } from "@naelao/http";
/**
 * One chat-app conversation takes one turn at a time. A message that arrives while the bot is working is
 * announced to that run, which either deals with it or leaves it to run next.
 */

export interface ChannelMessageTurn {
  /** The channel's own id for the message, used to reply to it. */
  id: string;
  text: string;
  /** Runs this message as its own turn. `waited` is true when it arrived during another turn. */
  run(waited: boolean): Promise<void>;
}

interface Waiting extends ChannelMessageTurn { announced: boolean }

export class ChannelTurns {
  private readonly busy = new Map<string, Waiting[]>();

  /** Runs the message now, or queues it when this conversation is already working. */
  async submit(conversation: string, message: ChannelMessageTurn): Promise<void> {
    const waiting = this.busy.get(conversation);
    if (waiting) { waiting.push({ ...message, announced: false }); return; }
    const queue: Waiting[] = [];
    this.busy.set(conversation, queue);
    try {
      let next: ChannelMessageTurn | undefined = message;
      for (let waited = false; next; waited = true, next = queue.shift()) {
        // One failed turn must not strand the messages behind it.
        await next.run(waited).catch((error) => console.error("[channels] turn failed:", errorLabel(error)));
      }
    } finally { this.busy.delete(conversation); }
  }

  /** What to tell the run in progress about messages it has not heard of yet. */
  notices(conversation: string): string[] {
    return (this.busy.get(conversation) ?? []).filter((message) => !message.announced).map((message) => {
      message.announced = true;
      return `While you were working, the person sent another message (id ${message.id}): ${JSON.stringify(message.text.slice(0, 2_000))}. `
        + `If it corrects, adds to or stops what you are doing, deal with it now and end your reply with [handled:${message.id}]. `
        + "Otherwise leave it alone: it gets its own turn after this one.";
    });
  }

  /** The run dealt with these, so they get no turn of their own. Only announced messages can be claimed. */
  handled(conversation: string, ids: readonly string[]): void {
    const waiting = this.busy.get(conversation);
    for (let index = (waiting?.length ?? 0) - 1; index >= 0; index--) {
      if (waiting![index]!.announced && ids.includes(waiting![index]!.id)) waiting!.splice(index, 1);
    }
  }
}

/** Takes the reply markers out of an answer: which message to tag, and which waiting ones it covered. */
export function readReplyMarks(output: string): { text: string; replyTo?: string; handled: string[] } {
  let replyTo: string | undefined;
  const handled: string[] = [];
  const text = output.replace(/[ \t]*\[(reply_to|handled):\s*(\d{1,20})\]/g, (_mark, kind: string, id: string) => {
    if (kind === "handled") handled.push(id); else replyTo ??= id;
    return "";
  }).trim();
  return { text, handled, ...(replyTo ? { replyTo } : {}) };
}
