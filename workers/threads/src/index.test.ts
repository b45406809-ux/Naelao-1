import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import worker from "./index.js";

describe("thread summary model default", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the shared default model for summary generation", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: DEFAULT_WORKING_MODEL });
      return Response.json({ content: [{ type: "text", text: "Summary." }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const db = {
      prepare(sql: string) {
        const statement = {
          bind() { return statement; },
          async first() {
            if (sql.includes("config_json")) return { config_json: "{}" };
            return { id: "thread-1", space_id: "space-1" };
          },
          async all() { return { results: [{ summary: "Session result", message_count: 2, created_at: "2026-01-01" }] }; },
          async run() { return { meta: { changes: 1 } }; },
        };
        return statement as unknown as D1PreparedStatement;
      },
    } as unknown as D1Database;
    const response = await worker.fetch!(new Request("https://threads/v1/threads/thread-1/summarize", {
      method: "POST",
      headers: { "x-naelao-tenant-id": "tenant-1" },
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: "test", PLATFORM_DB: db, LLM_GATEWAY_URL: "https://llm.example" }, {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ summary: "Summary." });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
