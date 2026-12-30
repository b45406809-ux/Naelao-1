/** D11.8.14: a large app's tools ranked by meaning, so a search in everyday words still finds the app's own names
 *  (B2: the right tool among ten matches 91% of the time at 504 tools, against 83.5% for word matching). */
export interface ListedTool { name: string; description?: string }
export type EmbedTexts = (texts: string[]) => Promise<number[][]>;

const MATCHES = 10;
const MAX_OTHER_NAMES = 1_000;
const BATCH = 100;
const MAX_CACHED = 4_000;
const vectors = new Map<string, number[]>();

const textOf = (tool: ListedTool) => `${tool.name.replace(/[_.-]+/g, " ")}: ${(tool.description ?? "").slice(0, 400)}`;
const unit = (vector: number[]) => { const length = Math.hypot(...vector) || 1; return vector.map((value) => value / length); };

async function embedAll(texts: string[], embed: EmbedTexts): Promise<number[][]> {
  const found = new Map(texts.filter((text) => vectors.has(text)).map((text) => [text, vectors.get(text)!]));
  const missing = [...new Set(texts.filter((text) => !found.has(text)))];
  const batches = Array.from({ length: Math.ceil(missing.length / BATCH) }, (_, index) => missing.slice(index * BATCH, (index + 1) * BATCH));
  await Promise.all(batches.map(async (batch) => {
    const made = await embed(batch);
    batch.forEach((text, index) => {
      const vector = made[index];
      if (!vector?.length) throw new Error("tool_embedding_unavailable");
      found.set(text, unit(vector));
      vectors.set(text, found.get(text)!);
    });
  }));
  while (vectors.size > MAX_CACHED) vectors.delete(vectors.keys().next().value!);
  return texts.map((text) => found.get(text)!);
}

/** The same answer shape the hub gives a search: the best matches in full and only the names of the rest. */
export async function rankToolsByMeaning<T extends ListedTool>(tools: readonly T[], query: string, embed: EmbedTexts) {
  const [asked, ...rest] = await embedAll([query.slice(0, 512), ...tools.map(textOf)], embed);
  const ranked = tools
    .map((tool, index) => ({ tool, score: rest[index]!.reduce((sum, value, at) => sum + value * asked![at]!, 0) }))
    .sort((a, b) => b.score - a.score)
    .map(({ tool }) => tool);
  return { tools: ranked.slice(0, MATCHES), disclosure: "search" as const, total: tools.length,
    other_names: ranked.slice(MATCHES, MATCHES + MAX_OTHER_NAMES).map((tool) => tool.name) };
}
