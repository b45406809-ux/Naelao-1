import { describe, expect, it } from "vitest";
import { batchChats, batchMemories } from "./api/import";

const chat = (id: string, count: number, size = 5) => ({ source: "chatgpt" as const, external_id: id, title: id, created_at: "2025-01-01T00:00:00.000Z", updated_at: "2025-01-01T00:00:00.000Z",
  messages: Array.from({ length: count }, (_, n) => ({ id: `${id}-${n}`, role: "user" as const, content: "x".repeat(size), created_at: "2025-01-01T00:00:00.000Z" })) });

describe("import batches", () => {
  it("stays inside the server's limits and keeps every message once, in order", () => {
    const chats = [chat("long", 1_500), chat("wide", 30, 100_000), ...Array.from({ length: 45 }, (_, n) => chat(`s${n}`, 1))];
    const batches = batchChats(chats);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(20);
      expect(batch.reduce((n, c) => n + c.messages.length, 0)).toBeLessThanOrEqual(1_000);
      expect(new TextEncoder().encode(JSON.stringify({ conversations: batch })).length).toBeLessThan(1024 * 1024);
    }
    expect(batches.flat().flatMap((c) => c.messages.map((m) => m.id))).toEqual(chats.flatMap((c) => c.messages.map((m) => m.id)));
  });
  it("sends memory one source at a time, a hundred at most", () => {
    const items = Array.from({ length: 150 }, (_, n) => ({ source: "claude" as const, label: "a", content: `${n}` }));
    expect(batchMemories(items).map((b) => [b.source, b.items.length])).toEqual([["claude", 100], ["claude", 50]]);
  });
});
