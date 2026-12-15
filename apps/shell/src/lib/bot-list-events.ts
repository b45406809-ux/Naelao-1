import type { Project } from "./api";

const BOT_LIST_CHANGED = "naelao:bot-list-changed";
export type BotListChange = {
  spaceId: string;
  viewerId: string;
  created?: Project;
  avatar?: { botId: string; key: string };
};

export function notifyBotListChanged(change: BotListChange): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(BOT_LIST_CHANGED, { detail: change }));
}

export function subscribeToBotListChanges(spaceId: string, viewerId: string, onChange: (change: BotListChange) => void): () => void {
  const listener = (event: Event) => {
    const change = (event as CustomEvent<BotListChange>).detail;
    if (change?.spaceId === spaceId && change.viewerId === viewerId) onChange(change);
  };
  window.addEventListener(BOT_LIST_CHANGED, listener);
  return () => window.removeEventListener(BOT_LIST_CHANGED, listener);
}
