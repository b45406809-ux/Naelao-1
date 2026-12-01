/** Test helper: adapts the legacy `AI.run` embedding mocks onto the OpenRouter embeddings route. */
interface AiLike { run: (model: string, input: { text: string | string[] }) => Promise<unknown> }

export function openRouterFromAi(ai: AiLike) {
  const fetchEmbeddings = (async (_url: unknown, init?: RequestInit) => {
    const input = (JSON.parse(String(init?.body)) as { input: string[] }).input;
    const result = (await ai.run("@cf/baai/bge-large-en-v1.5", { text: input.length === 1 ? input[0]! : input })) as { data?: number[][] };
    return Response.json({ data: (result.data ?? []).map((embedding, index) => ({ index, embedding })) });
  }) as unknown as typeof fetch;
  return { AI: ai as never, OPENROUTER_API_KEY: "test-openrouter-key", OPENROUTER_FETCH: fetchEmbeddings };
}
