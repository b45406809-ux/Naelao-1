// D22.M6.3: a small copy of the last opened chats, so public/offline.js can show them read-only with no network.
// It holds one person's chats only: lib/productAccount clears it when the sign-in is dropped or another account signs in.
import { readStored, writeStored } from "./local-store";

export const OFFLINE_CHATS_KEY = "naelao_offline_chats";
const MAX_CHATS = 5, MAX_MESSAGES = 30, MAX_TEXT = 2000;

export interface OfflineChat { id: string; title: string; messages: Array<{ role: string; text: string }> }

function read(owner: string): OfflineChat[] {
  try {
    const saved = JSON.parse(readStored(OFFLINE_CHATS_KEY) ?? "null") as { owner?: string; chats?: OfflineChat[] } | null;
    return saved?.owner === owner && Array.isArray(saved.chats) ? saved.chats : [];
  } catch {
    return [];
  }
}

export function rememberOfflineChat(owner: string, chat: { id: string; title: string; messages: ReadonlyArray<{ role: string; content: string }> }): void {
  const messages = chat.messages
    .filter((message) => (message.role === "user" || message.role === "assistant") && message.content.trim())
    .slice(-MAX_MESSAGES)
    .map((message) => ({ role: message.role, text: message.content.slice(0, MAX_TEXT) }));
  if (!messages.length) return;
  const chats = [{ id: chat.id, title: chat.title.slice(0, 120), messages }, ...read(owner).filter((other) => other.id !== chat.id)].slice(0, MAX_CHATS);
  writeStored(OFFLINE_CHATS_KEY, JSON.stringify({ owner, chats }));
}

/** Removes another person's chats. The owner is "<space>:<end user>". */
export function keepOfflineChatsFor(endUserId: string): void {
  try {
    const saved = JSON.parse(readStored(OFFLINE_CHATS_KEY) ?? "null") as { owner?: string } | null;
    if (saved && !saved.owner?.endsWith(`:${endUserId}`)) clearOfflineChats();
  } catch {
    clearOfflineChats();
  }
}

export function clearOfflineChats(): void {
  writeStored(OFFLINE_CHATS_KEY, null);
}
