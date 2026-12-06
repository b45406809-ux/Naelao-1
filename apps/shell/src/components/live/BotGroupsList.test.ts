import { describe, expect, it } from "vitest";
import type { ThreadSummary } from "@/lib/api";
import { botGroupThreads } from "./BotGroupsList";

const thread = (id: string, extra: Partial<ThreadSummary>) => ({ id, updated_at: "2026-12-06T10:00:00Z", ...extra }) as ThreadSummary;

describe("botGroupThreads", () => {
  it("lists groups the bot hosts, joined or is invited to, and skips plain chats", () => {
    const rows = [
      thread("hosted", { bot_group_members: [{ bot_id: "b1", role: "host", status: "accepted" }] }),
      thread("invited", { bot_group_members: [{ bot_id: "h", role: "host", status: "accepted" }, { bot_id: "b1", role: "guest", status: "pending" }] }),
      thread("other", { bot_group_members: [{ bot_id: "h", role: "host", status: "accepted" }] }),
      thread("plain", { project_id: "b1" }),
    ];
    expect(botGroupThreads(rows, "b1").map((row) => row.id).sort()).toEqual(["hosted", "invited"]);
  });
});
