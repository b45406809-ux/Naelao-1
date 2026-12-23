"use client";
import * as React from "react";
import { getMessages, type Message } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api/core";
import { askSharedBot, postSharedMessage, startSharedChat, type SharedProject } from "@/lib/api/shared-projects";

/** The shared chat: everyone writes to it, and a bot answers when someone asks it to. */
export function SharedChat({ spaceId, session, project, bots }: {
  spaceId: string; session: SessionCredentials; project: SharedProject; bots: Array<{ id: string; name: string }>;
}) {
  const [sessionId, setSessionId] = React.useState(project.session_id ?? null);
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const { sessionToken, endUserId } = session;

  const reload = React.useCallback(async (id: string) => {
    setMessages(await getMessages(spaceId, id, { sessionToken, endUserId }));
  }, [spaceId, sessionToken, endUserId]);
  React.useEffect(() => {
    if (!sessionId) return;
    void reload(sessionId).catch(() => setError("The chat could not be loaded."));
    const timer = window.setInterval(() => { void reload(sessionId).catch(() => undefined); }, 15_000);
    return () => window.clearInterval(timer);
  }, [sessionId, reload]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label); setError("");
    try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : "That did not work."); }
    finally { setBusy(""); }
  }
  async function send() {
    const content = text.trim();
    if (!content || !project.thread_id) return;
    await run("send", async () => {
      let id = sessionId;
      if (!id) { id = (await startSharedChat(spaceId, session, project.thread_id!)).id; setSessionId(id); }
      await postSharedMessage(spaceId, session, id, content);
      setText("");
      await reload(id);
    });
  }

  return <div>
    <ul aria-label={`${project.title} chat`} style={{ listStyle: "none", padding: 0, margin: "8px 0", maxHeight: 360, overflowY: "auto" }}>
      {messages.map((message) => {
        const from = (message as Message & { metadata?: { bot_name?: string } }).metadata?.bot_name;
        return <li key={message.id} style={{ padding: "4px 0", whiteSpace: "pre-wrap" }}>
          <strong>{message.role === "assistant" ? from ?? "Bot" : "Person"}:</strong> {message.content}
        </li>;
      })}
      {!messages.length && <li className="lp-bx-muted">No messages yet.</li>}
    </ul>
    <form className="lp-bx-line" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <input aria-label="Message" style={{ flex: 1, padding: "8px 14px", borderRadius: 999, border: "1px solid rgba(0,0,0,.15)", font: "inherit" }}
        maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} placeholder="Write to everyone" />
      <button type="submit" className="lp-bx-btn lp-bx-btn-sm" disabled={Boolean(busy) || !text.trim()}>Send</button>
    </form>
    {sessionId && project.thread_id && bots.map((bot) => <button key={bot.id} type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={Boolean(busy) || !messages.length}
      onClick={() => void run(bot.id, async () => { await askSharedBot(spaceId, session, project.id, bot.id, project.thread_id!); await reload(sessionId); })}>
      {busy === bot.id ? `${bot.name} is writing…` : `Ask ${bot.name} to reply`}
    </button>)}
    {error && <p role="alert" className="lp-bx-muted">{error}</p>}
  </div>;
}
