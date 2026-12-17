import { describe, expect, it, vi } from "vitest";
import { buildProjectMemoryStore, gateStructuredFacts, roleRankFor } from "./project-memory-client.js";
import type { MemoryRecallResult } from "./types.js";

const candidate = (text: string): MemoryRecallResult => ({
  id: text,
  layer: "structured_fact",
  text,
  score: 1,
});

describe("project memory Jev/Laya relevance gate", () => {
  it("normalizes authorization roles to the shared memory rank", () => {
    expect(roleRankFor("viewer")).toBe(0);
    expect(roleRankFor("editor")).toBe(1);
    expect(roleRankFor("admin")).toBe(2);
    expect(roleRankFor("owner")).toBe(3);
    expect(roleRankFor(9)).toBe(3);
  });

  it("propagates the effective rank to the project fact boundary", async () => {
    const fetch = vi.fn(async (request: Request) => {
      if (request.method === "GET") {
        return Response.json({ data: [{ id: "f1", entity: "launch", relation: "owner", attribute: "team", trust_score: 1, required_role_rank: 2, updated_at: "2026-11-18T00:00:00.000Z" }] });
      }
      return Response.json({ id: "f1" }, { status: 201 });
    });
    const store = buildProjectMemoryStore({
      spacesWorker: { fetch } as unknown as Fetcher,
      platformSecret: "secret",
      spaceId: "space",
      tenantId: "tenant",
      projectId: "project",
      mintInternalToken: async () => "signed",
      roleRank: () => 2,
    });
    const recalled = await store.recall({ text: "launch team", limit: 1 });
    expect(new URL((fetch.mock.calls[0]![0] as Request).url).searchParams.get("role_rank")).toBe("2");
    expect(recalled[0]).toMatchObject({ role_rank: 2, required_role_rank: 2, source_updated_at: "2026-11-18T00:00:00.000Z" });
    await store.remember({ entity: "launch", relation: "owner", attribute: "team", text: "" });
    const write = fetch.mock.calls[1]![0] as Request;
    expect(new URL(write.url).searchParams.get("role_rank")).toBe("2");
  });

  it("sends current effective rank when deleting a shared project fact", async () => {
    const fetch = vi.fn(async () => Response.json({ deleted: true }));
    const store = buildProjectMemoryStore({
      spacesWorker: { fetch } as unknown as Fetcher,
      platformSecret: "secret",
      spaceId: "space",
      tenantId: "tenant",
      projectId: "project",
      mintInternalToken: async () => "signed",
      roleRank: () => "editor",
    });
    await store.forget("fact-1");
    const request = fetch.mock.calls[0]![0] as Request;
    expect(request.method).toBe("DELETE");
    expect(new URL(request.url).searchParams.get("role_rank")).toBe("1");
  });

  it("uses a high-confidence typed score before admitting a fact", async () => {
    const score = vi.fn(async () => ({
      kind: "score" as const,
      value: 9,
      confidence: 0.96,
      provider: "openrouter" as const,
      policyCode: "project_fact_relevance",
    }));
    // The fact deliberately shares no exact query token: Jev must be allowed to recognize
    // semantic relevance before the deterministic lexical fallback is considered.
    const result = await gateStructuredFacts("refund window", [candidate("money back policy period 30 days")], { score } as never);
    expect(result).toHaveLength(1);
    expect(score).toHaveBeenCalledWith(expect.objectContaining({ policyCode: "project_fact_relevance" }));
  });

  it("rejects a low typed score and remains fail closed", async () => {
    const score = vi.fn(async () => ({
      kind: "score" as const,
      value: 4,
      confidence: 0.95,
      provider: "openrouter" as const,
      policyCode: "project_fact_relevance",
    }));
    await expect(gateStructuredFacts("refund window", [candidate("shipping status")], { score } as never)).resolves.toEqual([]);
  });

  it("falls back to deterministic relevance when the sentry is unavailable", async () => {
    const score = vi.fn(async () => { throw new Error("gateway unavailable"); });
    const result = await gateStructuredFacts("refund window", [candidate("refund policy window 30 days")], { score } as never);
    expect(result).toHaveLength(1);
  });

  it("does not fall back to trust alone when Jev/Laya fails", async () => {
    const score = vi.fn(async () => { throw new Error("system one offline"); });
    const result = await gateStructuredFacts("launch budget", [
      { id: "unrelated", layer: "structured_fact", text: "office color blue", score: 1 },
      { id: "related", layer: "structured_fact", text: "launch budget approved", score: 1 },
    ], { score } as never);
    expect(result.map((candidate) => candidate.id)).toEqual(["related"]);
  });
});

describe("D05.8.6 customer chat contact on project facts", () => {
  it("sends the customer contact id on both the facts GET and POST so the Space scopes the fact to that customer", async () => {
    const seen: URL[] = [];
    const fetch = vi.fn(async (request: Request) => {
      seen.push(new URL(request.url));
      if (request.method === "GET") return Response.json({ data: [] });
      return Response.json({ id: "f2" }, { status: 201 });
    });
    const store = buildProjectMemoryStore({
      spacesWorker: { fetch } as unknown as Fetcher,
      platformSecret: "secret",
      spaceId: "space",
      tenantId: "tenant",
      projectId: "project",
      mintInternalToken: async () => "signed",
      threadId: "thread-1",
      contactId: "contact-7",
    });
    await store.recall({ text: "order status", limit: 3 });
    await store.remember({ entity: "order", relation: "status", attribute: "shipped", text: "" });
    expect(seen.map(url => url.searchParams.get("contact_id"))).toEqual(["contact-7", "contact-7"]);
  });

  it("omits contact_id outside a customer chat", async () => {
    const fetch = vi.fn(async () => Response.json({ data: [] }));
    const store = buildProjectMemoryStore({
      spacesWorker: { fetch } as unknown as Fetcher,
      platformSecret: "secret",
      spaceId: "space",
      tenantId: "tenant",
      projectId: "project",
      mintInternalToken: async () => "signed",
    });
    await store.recall({ text: "anything", limit: 1 });
    expect(new URL((fetch.mock.calls[0]![0] as Request).url).searchParams.has("contact_id")).toBe(false);
  });
});
