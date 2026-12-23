import { describe, expect, it } from "vitest";
import { ChannelTurns, readReplyMarks } from "./channel-turns.js";
import { getAdapter } from "../launchpad/channels.js";

const gate = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve; }); return { wait, open }; };

describe("messages sent while the bot is working", () => {
  it("are announced once to the run, then take their own turn in order", async () => {
    const turns = new ChannelTurns(), first = gate(), ran: string[] = [];
    const message = (id: string, hold?: Promise<void>) => ({ id, text: `message ${id}`, run: async (waited: boolean) => { ran.push(`${id}:${waited}`); await hold; } });
    const running = turns.submit("chat", message("1", first.wait));
    await turns.submit("chat", message("2"));
    await turns.submit("chat", message("3"));
    expect(ran).toEqual(["1:false"]);
    expect(turns.notices("chat")).toHaveLength(2);
    expect(turns.notices("chat")).toHaveLength(0);
    first.open(); await running;
    expect(ran).toEqual(["1:false", "2:true", "3:true"]);
  });

  it("get no second turn when the run says it handled them, and only announced ones can be claimed", async () => {
    const turns = new ChannelTurns(), first = gate(), ran: string[] = [];
    const message = (id: string, hold?: Promise<void>) => ({ id, text: id, run: async () => { ran.push(id); await hold; } });
    const running = turns.submit("chat", message("1", first.wait));
    await turns.submit("chat", message("2"));
    turns.notices("chat");
    await turns.submit("chat", message("3"));
    turns.handled("chat", ["2", "3"]);
    first.open(); await running;
    expect(ran).toEqual(["1", "3"]);
  });

  it("still run when the turn before them fails, and other chats are not held up", async () => {
    const turns = new ChannelTurns(), first = gate(), ran: string[] = [];
    const running = turns.submit("chat", { id: "1", text: "a", run: async () => { await first.wait; throw new Error("x"); } });
    await turns.submit("chat", { id: "2", text: "b", run: async () => { ran.push("2"); } });
    await turns.submit("other", { id: "9", text: "c", run: async () => { ran.push("9"); } });
    first.open(); await running;
    expect(ran).toEqual(["9", "2"]);
  });

  it("reads and removes the reply marks", () => {
    expect(readReplyMarks("Done. [reply_to:41] [handled:42]")).toEqual({ text: "Done.", replyTo: "41", handled: ["42"] });
    expect(readReplyMarks("Plain [1] answer")).toEqual({ text: "Plain [1] answer", handled: [] });
  });
});

describe("a Telegram reply to an earlier message", () => {
  it("tells the bot which message was tagged, and ignores a topic's own first message", () => {
    const update = (reply: unknown) => getAdapter("telegram")!.normalizeInbound({ message: { message_id: 7, chat: { id: 5 }, from: { id: 5 }, text: "this one", reply_to_message: reply } });
    expect(update({ message_id: 3, from: { is_bot: true }, photo: [{}], caption: "A dog" })?.reply_to).toEqual({ id: "3", text: "A dog", from_bot: true, has_picture: true });
    expect(update({ message_id: 2, forum_topic_created: {} })?.reply_to).toBeUndefined();
  });
});
