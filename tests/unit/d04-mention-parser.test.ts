import { describe, expect, it } from "vitest";
import { extractMentionHandles, resolveGroupMentions, type MentionableBot } from "../../packages/agent-sdk/src/mention-parser.js";

// D04.M3.4 (A-D04-M3.4-1..3): the shared parser resolves handles identically wherever it runs, handles
// Unicode handles, enforces the 5-bot limit in mention order, and never runs a bot for an unmentioned message.
const bots: MentionableBot[] = [
  { botId: "bot-a", handle: "alex" },
  { botId: "bot-b", handle: "Café" },
  { botId: "bot-c", handle: "sam_2" },
  { botId: "bot-d", handle: "ana-maria" },
  { botId: "bot-e", handle: "e" },
  { botId: "bot-f", handle: "f" },
];

const cases: Array<[string, string[]]> = [
  ["hello everyone", []],
  ["@alex please check", ["bot-a"]],
  ["@ALEX please check", ["bot-a"]],
  ["@Alex and @alex again", ["bot-a"]],
  ["@Café ça va", ["bot-b"]],
  ["@café ça va", ["bot-b"]],
  ["@sam_2 ping", ["bot-c"]],
  ["@ana-maria hi", ["bot-d"]],
  ["@alex then @sam_2 then @ana-maria", ["bot-a", "bot-c", "bot-d"]],
  ["@sam_2 before @alex", ["bot-c", "bot-a"]],
  ["write to a@alex.example, not a mention", []],
  ["@unknown and @alex", ["bot-a"]],
  ["@alex. ends the sentence", ["bot-a"]],
  ["@@alex double at", []],
  ["@ana-maria-", ["bot-d"]],
  ["@a @b @c @d @e @f", ["bot-e", "bot-f"]],
];

describe("D04.M3.4 shared mention parser", () => {
  it.each(cases)("resolves %j", (text, expected) => {
    expect(resolveGroupMentions(text, bots).dispatch).toEqual(expected);
  });

  it("extracts handles in order, normalised, unicode-aware", () => {
    expect(extractMentionHandles("@Café and @Ana-Maria")).toEqual(["café", "ana-maria"]);
  });

  it("runs at most five bots per message and reports the sixth as not called", () => {
    const many: MentionableBot[] = ["a", "b", "c", "d", "e", "f"].map((handle) => ({ botId: `bot-${handle}`, handle }));
    const result = resolveGroupMentions("@a @b @c @d @e @f", many);
    expect(result.dispatch).toEqual(["bot-a", "bot-b", "bot-c", "bot-d", "bot-e"]);
    expect(result.notCalled).toEqual([{ botId: "bot-f", handle: "f", reason: "limit" }]);
  });

  it("an ambiguous handle (two bots with the same handle) matches neither bot", () => {
    const dup: MentionableBot[] = [{ botId: "x1", handle: "Sam" }, { botId: "x2", handle: "sam" }];
    expect(resolveGroupMentions("@SAM are you there", dup).dispatch).toEqual([]);
  });
});
