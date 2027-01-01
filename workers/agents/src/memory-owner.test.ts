import { describe, expect, it } from "vitest";
import { memoryScopeForPerson } from "./memory-owner.js";

const db = (roles: Record<string, string>) => ({ prepare: () => ({ bind: (_s: string, _t: string, user: string) => ({ first: async () => roles[user] ? { role: roles[user] } : null }) }) }) as unknown as D1Database;
const ask = (userId: string | undefined, spaceBot: boolean, botOwner?: string) => memoryScopeForPerson(db({ ana: "owner", ben: "member", cy: "admin" }),
  { spaceId: "s", tenantId: "t", scope: spaceBot ? "_assistant" : "bot-1", userId, spaceBot, botOwner });

describe("whose memory a run reads", () => {
  it("keeps the Space bot's memory to the Space owner", async () => {
    expect(await ask("ana", true)).toBe("_assistant");
    expect(await ask("ben", true)).toBe("_assistant~ben");
    expect(await ask("cy", true)).toBe("_assistant~cy");
    expect(await ask(undefined, true)).toBe("_assistant");
  });

  it("keeps a bot's memory to its owner", async () => {
    expect(await ask("ben", false, "ben")).toBe("bot-1");
    expect(await ask("cy", false, "ben")).toBe("bot-1~cy");
    expect(await ask(undefined, false, "ben")).toBe("bot-1");
  });

  it("keeps a person apart when the Space's roles cannot be read", async () => {
    const broken = { prepare: () => { throw new Error("down"); } } as unknown as D1Database;
    expect(await memoryScopeForPerson(broken, { spaceId: "s", tenantId: "t", scope: "_assistant", userId: "ana", spaceBot: true })).toBe("_assistant~ana");
  });
});
