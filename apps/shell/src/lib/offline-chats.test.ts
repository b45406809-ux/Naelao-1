import { beforeEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_CHATS_KEY, clearOfflineChats, rememberOfflineChat } from "./offline-chats";
import { clearProductSession, logIn } from "./productAccount";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
const read = () => JSON.parse(store.get(OFFLINE_CHATS_KEY)!) as { owner: string; chats: Array<{ id: string; messages: Array<{ role: string; text: string }> }> };
const say = (role: string, content: string) => ({ role, content });

describe("offline chat cache (D22.M6.3)", () => {
  it("keeps the last opened chats, newest first, without tool messages", () => {
    for (let i = 0; i < 7; i++) rememberOfflineChat("o", { id: `s${i}`, title: "t", messages: [say("user", "hi"), say("tool", "secret"), say("assistant", "")] });
    expect(read().chats.map((chat) => chat.id)).toEqual(["s6", "s5", "s4", "s3", "s2"]);
    expect(read().chats[0]!.messages).toEqual([{ role: "user", text: "hi" }]);
  });

  it("bounds what is kept", () => {
    rememberOfflineChat("o", { id: "s", title: "t", messages: Array.from({ length: 80 }, (_, i) => say("user", `${i}:${"x".repeat(9000)}`)) });
    const [chat] = read().chats;
    expect(chat!.messages).toHaveLength(30);
    expect(chat!.messages.at(-1)!.text.startsWith("79:")).toBe(true);
    expect(chat!.messages[0]!.text.length).toBe(2000);
  });

  it("never mixes two people's chats, and clears", () => {
    rememberOfflineChat("a", { id: "s1", title: "t", messages: [say("user", "mine")] });
    rememberOfflineChat("b", { id: "s2", title: "t", messages: [say("user", "theirs")] });
    expect(read()).toMatchObject({ owner: "b", chats: [{ id: "s2" }] });
    clearOfflineChats();
    expect(store.size).toBe(0);
  });

  const signInAs = async (id: string) => {
    vi.stubGlobal("fetch", async () => Response.json({ end_user_id: id, session_token: "t", expires_at: "2099-01-01T00:00:00Z" }));
    await logIn("product", "a@b.test", "pw");
  };

  it("goes when another account signs in, and stays for the same one", async () => {
    rememberOfflineChat("space:u1", { id: "s", title: "t", messages: [say("user", "mine")] });
    await signInAs("u1");
    expect(store.has(OFFLINE_CHATS_KEY)).toBe(true);
    await signInAs("u2");
    expect(store.has(OFFLINE_CHATS_KEY)).toBe(false);
  });

  it("goes when this browser forgets the sign-in", () => {
    rememberOfflineChat("space:u1", { id: "s", title: "t", messages: [say("user", "mine")] });
    clearProductSession("product");
    expect(store.has(OFFLINE_CHATS_KEY)).toBe(false);
  });
});
