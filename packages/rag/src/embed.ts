/**
 * Embeddings through OpenRouter (`POST https://openrouter.ai/api/v1/embeddings`), default model
 * `baai/bge-m3` (dimension 1024, multilingual), stored in Naelao as
 * `openrouter/baai/bge-m3` (`DEFAULT_KNOWLEDGE_EMBEDDING_MODEL` in @naelao/billing-core).
 * No Workers AI binding is used.
 */

export interface EmbedResult {
  /** Embedding vector (1024-dimensional for the default knowledge model) */
  embedding: number[];
  /** Approximate token count (chars / 4) */
  tokenCount: number;
}

/** Credentials and model for one embedding call. */
export interface EmbedClient {
  /** OpenRouter API key; embedding fails with `openrouter_key_missing` when empty. */
  apiKey: string | undefined;
  /** Stored model id (`openrouter/...`) or bare OpenRouter id; defaults to bge-m3 (1024). */
  model?: string | undefined;
  /** Injectable for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export const OPENROUTER_EMBEDDINGS_URL = "https://openrouter.ai/api/v1/embeddings";
/** Mirror of DEFAULT_KNOWLEDGE_EMBEDDING_MODEL (this package has no billing-core dependency). */
export const DEFAULT_EMBED_MODEL = "openrouter/baai/bge-m3";
const OPENROUTER_PREFIX = "openrouter/";
const EMBED_BATCH_LIMIT = 100;

interface EmbeddingsResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
}

/** Pull the vector out of one entry. */
function vectorOf(item: { embedding?: number[] } | undefined): number[] | null {
  const vector = item && Array.isArray(item.embedding) ? item.embedding : null;
  return vector && vector.length > 0 && vector.every(Number.isFinite) ? vector : null;
}

async function requestEmbeddings(client: EmbedClient, input: string[]): Promise<EmbeddingsResponse> {
  if (!client.apiKey) throw new Error("openrouter_key_missing");
  const model = client.model ?? DEFAULT_EMBED_MODEL;
  const response = await (client.fetch ?? fetch)(OPENROUTER_EMBEDDINGS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${client.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: model.startsWith(OPENROUTER_PREFIX) ? model.slice(OPENROUTER_PREFIX.length) : model,
      input,
      // Owner decision (2027-01-01): only hosts that neither store nor train on the text.
      provider: { data_collection: "deny", zdr: true },
    }),
  });
  if (!response.ok) throw new Error(`embed: OpenRouter returned HTTP ${response.status}`);
  const body = (await response.json()) as EmbeddingsResponse;
  // Responses carry an `index`; order by it so a reordered batch still lines up with the input.
  if (Array.isArray(body.data) && body.data.every((d) => typeof d?.index === "number")) {
    body.data = [...body.data].sort((a, b) => (a.index as number) - (b.index as number));
  }
  return body;
}

/** Embed a single text string. */
export async function embedText(client: EmbedClient, text: string): Promise<EmbedResult> {
  if (typeof text !== "string")
    throw new TypeError("embedText: text must be a string");
  const response = await requestEmbeddings(client, [text]);
  const first = vectorOf(response.data?.[0]);
  if (!first) {
    throw new Error("embedText: OpenRouter returned no usable embedding");
  }
  return { embedding: first, tokenCount: Math.ceil(text.length / 4) };
}

/**
 * Embed multiple texts, batching automatically in groups of 100.
 */
export async function embedBatch(
  client: EmbedClient,
  texts: string[]
): Promise<EmbedResult[]> {
  if (!Array.isArray(texts) || texts.some((text) => typeof text !== "string")) {
    throw new TypeError("embedBatch: texts must be an array of strings");
  }
  if (texts.length === 0) return [];

  const results: EmbedResult[] = [];
  let embeddingDimensions: number | undefined;

  for (let i = 0; i < texts.length; i += EMBED_BATCH_LIMIT) {
    const batch = texts.slice(i, i + EMBED_BATCH_LIMIT);
    const response = await requestEmbeddings(client, batch);

    if (!response.data || response.data.length !== batch.length) {
      throw new Error(
        `embedBatch: OpenRouter returned ${response.data?.length ?? 0} embeddings for ${batch.length} texts`
      );
    }

    for (let j = 0; j < batch.length; j++) {
      const vector = vectorOf(response.data[j]);
      const text = batch[j];
      // Fail here, loudly, rather than passing an undefined vector down to Vectorize.
      if (!vector || text === undefined) {
        throw new Error(
          `embedBatch: missing or malformed embedding at index ${i + j}`
        );
      }
      if (
        embeddingDimensions !== undefined &&
        vector.length !== embeddingDimensions
      ) {
        throw new Error(
          `embedBatch: inconsistent embedding dimensions at index ${i + j}`
        );
      }
      embeddingDimensions = vector.length;
      results.push({ embedding: vector, tokenCount: Math.ceil(text.length / 4) });
    }
  }

  return results;
}
