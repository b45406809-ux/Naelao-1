import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EMBED_MODEL,
  type EmbedClient,
  OPENROUTER_EMBEDDINGS_URL,
  embedBatch,
  embedText,
} from "../../packages/rag/src/embed.js";

/** A 1024-float vector, the default embedding model's dimension. */
function vec(seed: number): number[] {
  return Array.from({ length: 1024 }, (_, i) => (seed + i) / 10000);
}

function mockEmbeddingClient(dataForInput: (input: string[]) => unknown[]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init: init ?? {} });
      const body = JSON.parse(String(init?.body)) as {
        model?: string;
        input?: string[];
      };
      const inputTexts = Array.isArray(body.input) ? body.input : [];
      return Response.json({
        data: dataForInput(inputTexts),
      });
    }
  );
  const client: EmbedClient = {
    apiKey: "synthetic-openrouter-key",
    fetch: fetcher as typeof fetch,
  };
  return { client, fetcher, requests };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("embedding against the OpenRouter response contract", () => {
  it("reads an OpenAI-compatible embedding entry", async () => {
    const { client, fetcher, requests } = mockEmbeddingClient((input) =>
      input.map((_, index) => ({ embedding: vec(index + 1), index }))
    );
    const res = await embedText(client, "hello world");

    expect(res.embedding).toHaveLength(1024);
    expect(res.embedding[0]).toBeCloseTo(0.0001);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(requests[0]?.url).toBe(OPENROUTER_EMBEDDINGS_URL);
    expect(requests[0]?.init.headers).toMatchObject({
      authorization: "Bearer synthetic-openrouter-key",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
      model: DEFAULT_EMBED_MODEL.replace(/^openrouter\//, ""),
      input: ["hello world"],
      provider: { data_collection: "deny", zdr: true },
    });
  });

  it("batches without losing or mangling any vector", async () => {
    const { client, requests } = mockEmbeddingClient((input) =>
      input.map((_, index) => ({ embedding: vec(index + 1), index }))
    );
    const results = await embedBatch(client, ["a", "b", "c"]);
    expect(results).toHaveLength(3);
    expect(requests).toHaveLength(1);
    for (const result of results) {
      expect(result.embedding).toHaveLength(1024);
      expect(Array.isArray(result.embedding)).toBe(true);
      expect(result.embedding.every((n) => typeof n === "number")).toBe(true);
    }
  });

  it("still accepts the object embedding form", async () => {
    const { client } = mockEmbeddingClient((input) =>
      input.map((_, index) => ({ embedding: vec(index + 4), index }))
    );
    const results = await embedBatch(client, ["a", "b"]);
    expect(results).toHaveLength(2);
    expect(results[0]?.embedding).toHaveLength(1024);
  });

  it("throws before passing a malformed embedding downstream", async () => {
    const { client } = mockEmbeddingClient(() => [{ notAnEmbedding: true }]);
    await expect(embedBatch(client, ["a"])).rejects.toThrow(
      /missing or malformed embedding/
    );
  });

  it("reports a short response as a count mismatch", async () => {
    const { client } = mockEmbeddingClient(() => [
      { embedding: vec(1), index: 0 },
    ]);
    await expect(embedBatch(client, ["a", "b"])).rejects.toThrow(
      /returned 1 embeddings for 2/
    );
  });

  it("returns nothing for no input without calling the model", async () => {
    const { client, fetcher } = mockEmbeddingClient(() => []);
    expect(await embedBatch(client, [])).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
