import { vi } from "vitest";

/**
 * Test helper: routes OpenRouter requests (speech-to-text on the transcriptions route or as chat
 * `input_audio`, image reading via `image_url`) made through the global fetch into a single spy, so route tests can keep asserting
 * "the model was / was not called". The spy is called as `spy(modelId, { task, question, audio })`
 * and returns `{ answer }` (image) or `{ text }` (audio). Any request to another host fails the test.
 */
export function stubOpenRouterMedia(spy: (model: string, input: Record<string, unknown>) => Promise<unknown>): void {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url) === "https://openrouter.ai/api/v1/audio/transcriptions") {
      const heard = JSON.parse(String(init?.body)) as { model: string; input_audio: { data: string } };
      return Response.json({ text: ((await spy(heard.model, { task: "transcribe", audio: heard.input_audio })) as { text?: string }).text ?? "" });
    }
    if (String(url) !== "https://openrouter.ai/api/v1/chat/completions") throw new Error(`unexpected host: ${String(url)}`);
    const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: Array<{ type: string; text?: string; input_audio?: { data: string } }> | string }> };
    const content = body.messages[0]!.content;
    const parts = Array.isArray(content) ? content : [];
    const prompt = parts.find((p) => p.type === "text")?.text ?? "";
    const isAudio = parts.some((p) => p.type === "input_audio");
    const out = await spy(body.model, isAudio ? { task: "transcribe", audio: parts.find((p) => p.type === "input_audio")!.input_audio } : { task: "query", question: prompt }) as { answer?: string; text?: string };
    return Response.json({ choices: [{ message: { content: (isAudio ? out.text : out.answer) ?? "" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  });
}
