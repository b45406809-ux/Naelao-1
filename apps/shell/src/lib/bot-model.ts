// 11.G9: the model a bot runs on, and what each model costs.
import { apiFetch, type SessionCredentials } from "@/lib/api";

/** The "typical task" the estimate is for; the same budget as the billing worker's model preview. */
export const TYPICAL_TASK_TOKENS = { input: 4_000, output: 1_000 } as const;
export interface ListPrice { listInUsdPer1M: number; listOutUsdPer1M: number }

export const typicalTaskUsd = (price: ListPrice): number =>
  (TYPICAL_TASK_TOKENS.input * price.listInUsdPer1M + TYPICAL_TASK_TOKENS.output * price.listOutUsdPer1M) / 1_000_000;

const usd = (value: number) => `$${Number(value.toFixed(value >= 0.01 ? 3 : 4))}`;
export const priceLine = (price: { listInUsdPer1M: number | null; listOutUsdPer1M: number | null }): string =>
  price.listInUsdPer1M === null || price.listOutUsdPer1M === null ? "Its price is not listed" : `${usd(price.listInUsdPer1M / 1000)} in, ${usd(price.listOutUsdPer1M / 1000)} out per 1,000 tokens. A typical task costs about ${usd(typicalTaskUsd(price as ListPrice))}`;

type Listener = (botId: string, model: string | null) => void;
const listeners = new Set<Listener>();
export function onBotModelChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const path = (spaceId: string, botId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(botId)}/model`;

export async function getBotModel(spaceId: string, botId: string, session: SessionCredentials): Promise<string | null> {
  return (await apiFetch<{ model: string | null }>(path(spaceId, botId), { session })).model;
}

export async function setBotModel(spaceId: string, botId: string, model: string | null, session: SessionCredentials): Promise<void> {
  await apiFetch(path(spaceId, botId), { method: "PUT", session, body: JSON.stringify({ model }) });
  for (const listener of listeners) listener(botId, model);
}
