// D22.M2.2 / 11.G14: what is typed in a chat's composer, kept per chat.
import { readStored, writeStored } from "./local-store";

/** A chat not yet started has a key made afresh on every page load ("bot:new:<id>"): drop the id. */
export const stableChatKey = (sessionKey: string) => sessionKey.replace(/:new:.*$/, ":new");

export function chatDraftKey(endUserId: string, spaceId: string, sessionId: string | null | undefined, sessionKey: string): string {
  return `naelao_draft:${endUserId}:${spaceId}:${sessionId ?? stableChatKey(sessionKey)}`;
}

export const loadDraft = (key: string): string => readStored(key) ?? "";
export const saveDraft = (key: string, text: string): void => writeStored(key, text || null);
