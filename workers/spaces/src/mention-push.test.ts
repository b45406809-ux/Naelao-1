import { describe, expect, it, vi } from "vitest";
import { mentionedUserIds, pushMentions } from "./mention-push.js";

const people = [{ userId: "u1", name: "Ann" }, { userId: "u2", name: "Ann Lee" }, { userId: "u3", name: "Bo" }];

describe("@mention of a person (D22.W12, 11.G6)", () => {
  it("matches the longest name, on a word boundary, ignoring case", () => {
    expect(mentionedUserIds("hi @ann lee and @BO!", people)).toEqual(["u2", "u3"]);
    expect(mentionedUserIds("@Anna mail bo@ann.com", people)).toEqual([]);
  });

  it("pushes each mentioned participant once, never the author, without the message text", async () => {
    const fetch = vi.fn(async (_request: Request) => new Response("{}"));
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [
      { end_user_id: "u1", display_name: "Ann" }, { end_user_id: "u3", display_name: "Bo" },
    ] }) }) }) };
    await pushMentions({ PLATFORM_DB: db as never, NOTIFICATIONS_WORKER: { fetch } as never, PLATFORM_SECRET: "s" }, {
      tenantId: "t", spaceId: "sp", threadId: "th", messageId: "m1", authorId: "u1", participantIds: ["u1", "u3"], content: "@Bo @Ann private words",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const sent = await (fetch.mock.calls[0]![0]).json() as Record<string, string>;
    expect(sent).toMatchObject({ channel: "web_push", space_id: "sp", user_id: "u3", alert_kind: "mention", notification_id: "mention:th:m1:u3" });
    expect(JSON.stringify(sent)).not.toContain("private words");
  });

  it("does nothing without an @ and never throws", async () => {
    const prepare = vi.fn(() => { throw new Error("db down"); });
    const env = { PLATFORM_DB: { prepare } as never, NOTIFICATIONS_WORKER: { fetch: vi.fn() } as never, PLATFORM_SECRET: "s" };
    const input = { tenantId: "t", spaceId: "sp", threadId: "th", messageId: "m", authorId: "u1", participantIds: ["u3"] };
    await pushMentions(env, { ...input, content: "hello" });
    expect(prepare).not.toHaveBeenCalled();
    await expect(pushMentions(env, { ...input, content: "@Bo" })).resolves.toBeUndefined();
  });
});
