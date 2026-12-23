import { describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

// D12.M6.1: a photo must be saved where the run that looks for it reads.
describe("channel chat files", () => {
  const call = async (projectId?: string, spaceBot: string | null = "space-bot") => {
    const build = vi.fn(async () => ({}));
    const self = { resolveSpaceBotProjectId: async () => spaceBot, buildScriptEngineEnv: build };
    const method = (NaelaoAgentDO.prototype as unknown as { channelFilesEnv(input: object): Promise<unknown> }).channelFilesEnv;
    await method.call(self, { spaceId: "s", tenantId: "t", userId: "u", projectId });
    return build.mock.calls.map((args: unknown[]) => args[4]);
  };
  it("uses the Space bot's files when the chat names no bot, and the bot's own otherwise", async () => {
    expect(await call()).toEqual(["space-bot"]);
    expect(await call("bot-1")).toEqual(["bot-1"]);
    expect(await call(undefined, null)).toEqual([]);
  });
});
