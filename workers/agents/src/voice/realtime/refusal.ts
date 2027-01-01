/** Why OpenRouter would not open a live voice session: its own words, for staging checks only (agent.ts).
 * Returned to the caller of the check, never logged, and never holding a key. */
const clean = (text: string) => text.replace(/sk-[A-Za-z0-9_-]{8,}/g, "[key]").replace(/\s+/g, " ").slice(0, 600);

const said = async (response: Response) => {
  if (response.webSocket) {
    response.webSocket.accept();
    response.webSocket.close(1000, "check_only");
    return `${response.status} opened`;
  }
  return `${response.status} ${clean(await response.text().catch(() => ""))}`.trim();
};

/** With Naelao's key, also asks the model list and a free model, to tell the key from the model. */
export async function whyRefused(refused: Response, key?: string): Promise<Record<string, string>> {
  const detail: Record<string, string> = { session: await said(refused) };
  if (!key) return detail;
  const authorization = `Bearer ${key}`;
  const ask = (request: Promise<Response>) => request.then(said).catch(() => "not reached");
  detail["model_list"] = await ask(fetch("https://openrouter.ai/api/alpha/realtime/models", { headers: { authorization } }));
  detail["free_model"] = await ask(fetch("https://openrouter.ai/api/alpha/realtime?model=inworld%2Finworld-tts-2-realtime%3Afree", { headers: { upgrade: "websocket", authorization } }));
  return detail;
}
