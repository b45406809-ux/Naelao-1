import { describe, expect, it } from "vitest";
import { channelProgressReporter, signChannelUpdates, verifiedChannelUpdates } from "./channel-progress.js";

describe("live updates in a chat app", () => {
  it("sends each step's update once, and never partial text or the answer", () => {
    const sent: string[] = [];
    const report = channelProgressReporter((text) => sent.push(text));
    report({ phase: "reason", detail: "run", narration: "Checking Instagram" });
    report({ phase: "reason", detail: "run", narration: "Checking Instagram" });
    report({ phase: "reason", detail: "run", partial: true, narration: "Half a sen" });
    report({ phase: "reason", detail: "answer", narration: "Writing the reply" });
    report({ phase: "run", narration: "a tool step" });
    report({ phase: "reason", detail: "run", message: "Found three posts.", narration: "Reading" });
    expect(sent).toEqual(["Checking Instagram", "Found three posts."]);
  });

  it("accepts a destination only as signed for that chat", async () => {
    const signed = await signChannelUpdates("secret", "t", "channel-telegram-a", { channel: "telegram", to: "5" });
    expect(await verifiedChannelUpdates("secret", "t", "channel-telegram-a", signed)).toEqual(signed);
    expect(await verifiedChannelUpdates("secret", "t", "channel-telegram-a", { ...signed, to: "6" })).toBeUndefined();
    expect(await verifiedChannelUpdates("secret", "t", "channel-telegram-b", signed)).toBeUndefined();
    expect(await verifiedChannelUpdates("secret", "t", "channel-telegram-a", { channel: "telegram", to: "5", signature: "x" })).toBeUndefined();
  });
});
