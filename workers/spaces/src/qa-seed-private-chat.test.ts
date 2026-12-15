import { describe, expect, it } from "vitest";
import { runPrivateChatSeedFixture } from "./qa-seed-private-chat.js";

const now = "2026-12-12T10:00:00.000Z";
const spaceId = "space-qa";
const ownerId = "owner-qa";
const projectId = "bot-qa";
const sessionId = "session-qa";
const thread = {
  id: "thread-qa", space_id: spaceId, project_id: projectId, session_id: sessionId,
  created_by: ownerId, status: "active", thread_kind: "primary", thread_tier: "tier_4_scratchpad",
  client_encrypted: 0, system_internal: 0, group_project_ids: null,
};

function fixtureFetcher(options: { seedThrowsAfterWrite?: boolean; candidates?: typeof thread[] } = {}) {
  const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
  let seeded = false;
  let cleaned = false;
  const fetcher = {
    async fetch(request: Request) {
      const url = new URL(request.url);
      const body = request.method === "POST" ? await request.json() as Record<string, unknown> : undefined;
      calls.push({ path: url.pathname + url.search, method: request.method, body });
      if (request.method === "GET" && url.pathname.endsWith("/projects")) {
        return Response.json({ data: [{ id: projectId, space_id: spaceId, status: "active", created_by: ownerId }] });
      }
      if (request.method === "GET" && url.pathname.endsWith("/threads")) {
        return Response.json({ data: options.candidates ?? [thread] });
      }
      if (url.pathname === "/internal/qa/seed/messages") {
        seeded = true;
        if (options.seedThrowsAfterWrite) throw new Error("synthetic lost response");
        return Response.json({ seed_batch_id: body?.seed_batch_id, inserted_or_reconciled: 1, messages: [{ id: "message-qa" }] });
      }
      if (url.pathname === "/internal/qa/unseed") {
        if (!seeded) return Response.json({ seed_batch_id: body?.seed_batch_id, deleted: 0 });
        if (!cleaned) { cleaned = true; return Response.json({ seed_batch_id: body?.seed_batch_id, deleted: 1 }); }
        return Response.json({ seed_batch_id: body?.seed_batch_id, deleted: 0 });
      }
      return Response.json({ error_code: "unexpected_fixture_request" }, { status: 404 });
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

describe("private staging foreground chat fixture", () => {
  it("uses owner metadata, seeds one messages-array row, and verifies exact cleanup plus empty replay", async () => {
    const { fetcher, calls } = fixtureFetcher();
    const receipt = await runPrivateChatSeedFixture({ fetcher, headers: { "x-naelao-role": "owner" }, spaceId,
      ownerId, batchId: "w0-foreground-1797156000000", createdAt: now });
    expect(receipt).toMatchObject({ insertedOrReconciled: 1, deleted: 1, emptyReplayDeleted: 0, cleanupVerified: true, success: true });
    expect(calls[1]?.path).toBe(`/spaces/${spaceId}/threads?project_id=${projectId}&bot_chat=true`);
    const seed = calls.find((call) => call.path === "/internal/qa/seed/messages");
    expect(seed?.body?.messages).toEqual([{ row_id: "inert", role: "user", content: "Synthetic W0 foreground fixture; inert test data.", created_at: now }]);
    expect(calls.filter((call) => call.path === "/internal/qa/unseed").map((call) => call.body?.seed_batch_id)).toEqual([
      "w0-foreground-1797156000000", "w0-foreground-1797156000000",
    ]);
    const redacted = JSON.stringify(receipt);
    for (const privateValue of [spaceId, ownerId, projectId, sessionId, "thread-qa", "Synthetic W0 foreground fixture"]) {
      expect(redacted).not.toContain(privateValue);
    }
  });

  it("cleans only the known batch after an ambiguous seed response", async () => {
    const { fetcher, calls } = fixtureFetcher({ seedThrowsAfterWrite: true });
    const receipt = await runPrivateChatSeedFixture({ fetcher, headers: {}, spaceId, ownerId,
      batchId: "w0-foreground-ambiguous", createdAt: now });
    expect(receipt).toMatchObject({ insertedOrReconciled: 0, deleted: 1, emptyReplayDeleted: 0, cleanupVerified: true, success: false });
    expect(calls.filter((call) => call.path === "/internal/qa/seed/messages")).toHaveLength(1);
    expect(calls.filter((call) => call.path === "/internal/qa/unseed")).toHaveLength(2);
    expect(calls.filter((call) => call.path === "/internal/qa/unseed").every((call) => call.body?.seed_batch_id === "w0-foreground-ambiguous")).toBe(true);
  });

  it("refuses an ambiguous owner-chat selection before any write", async () => {
    const { fetcher, calls } = fixtureFetcher({ candidates: [thread, { ...thread, id: "thread-qa-2", session_id: "session-qa-2" }] });
    const receipt = await runPrivateChatSeedFixture({ fetcher, headers: {}, spaceId, ownerId,
      batchId: "w0-foreground-ambiguous-selection", createdAt: now });
    expect(receipt).toMatchObject({ selected: false, outcome: "selection_ambiguous", success: false });
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("does not seed in cleanup-only mode and confirms the empty replay", async () => {
    const { fetcher, calls } = fixtureFetcher();
    const receipt = await runPrivateChatSeedFixture({ fetcher, headers: {}, spaceId, ownerId,
      batchId: "w0-foreground-cleanup", createdAt: now, cleanupOnly: true });
    expect(receipt).toMatchObject({ insertedOrReconciled: 0, deleted: 0, emptyReplayDeleted: 0, cleanupVerified: true, success: true });
    expect(calls.some((call) => call.path === "/internal/qa/seed/messages")).toBe(false);
  });
});
