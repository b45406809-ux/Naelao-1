"use client";

/**
 * D08b.M3.i: the live browser view in the canvas. When a task's browser is open, the canvas shows
 * it: the page's title and address, which browser it runs in (the fast reader or Chromium), and
 * Watch live / Take control. Watching or taking control opens Cloudflare's live view of the page
 * here; a Kitesurf page first moves to Chromium, since only Chromium has a picture to show. While
 * the person has control the agent waits; Hand back gives it the page again.
 */
import * as React from "react";
import { liveBrowserAction, listLiveBrowsers, type LiveBrowserLink, type LiveBrowserSession, type SessionCredentials } from "@/lib/api";
import { ApiError } from "@/lib/request";
import { getChatSessionId } from "@/lib/chatSession";
import "@/app/live-browser.css";

/** Poll interval while the browser endpoint answers. */
export const BROWSER_POLL_MS = 4000;
/** After a 404 session_unavailable (the session has no browser endpoint yet), poll once a minute. */
export const BROWSER_POLL_BACKOFF_MS = 60_000;

/** The session to poll: the thread's own session id when it has one, else the session the chat
 *  stored for this thread. Null means there is no session yet, so no request is made. */
export function pollableSessionId(explicit: string | null | undefined, stored: string | null | undefined): string | null {
  return explicit || stored || null;
}

/** Delay before the next poll, by how the last one ended. */
export function browserPollDelay(outcome: "ok" | "unavailable" | "error"): number {
  return outcome === "unavailable" ? BROWSER_POLL_BACKOFF_MS : BROWSER_POLL_MS;
}

/** The chat's session id for this thread, from the same storage the chat writes. Updates when the
 *  chat creates a session (naelao:session-created), so polling starts without a reload. */
function useStoredChatSessionId(spaceId: string, threadKey: string): string | null {
  const [id, setId] = React.useState<string | null>(() => getChatSessionId(spaceId, threadKey));
  React.useEffect(() => {
    setId(getChatSessionId(spaceId, threadKey));
    const onCreated = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId?: string; sessionId?: string; threadId?: string | null }>).detail;
      if (detail?.spaceId === spaceId && detail.threadId === threadKey && detail.sessionId) setId(detail.sessionId);
    };
    window.addEventListener("naelao:session-created", onCreated);
    return () => window.removeEventListener("naelao:session-created", onCreated);
  }, [spaceId, threadKey]);
  return id;
}
/** A browser the agent touched in the last ten minutes is still worth showing. */
const RECENT_MS = 10 * 60_000;

export function pickLiveBrowser(sessions: readonly LiveBrowserSession[], now: number): LiveBrowserSession | undefined {
  return [...sessions].filter((item) => item.expires_at > now && now - item.updated_at < RECENT_MS)
    .sort((a, b) => b.updated_at - a.updated_at)[0];
}

export function engineLabel(engine: LiveBrowserSession["engine"]): string {
  return engine === "chromium" ? "Chromium" : "Fast reader";
}

export function liveBrowserError(error: unknown): string {
  const code = error instanceof ApiError ? error.errorCode ?? "" : "";
  if (code === "browser_session_closed" || code === "browser_session_not_found") return "This browser has closed.";
  if (code === "browser_live_view_requires_chromium") return "This bot can't use the full browser, so there's no live view for this page.";
  if (code === "browser_grant_revoked") return "You no longer have access to this browser.";
  return "The live view didn't open. Try again in a moment.";
}

function host(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export function LiveBrowserView({ spaceId, threadKey, explicitSessionId, creds, fallback }: {
  spaceId: string; threadKey: string; explicitSessionId?: string | null; creds: SessionCredentials; fallback: React.ReactNode;
}) {
  const storedSessionId = useStoredChatSessionId(spaceId, threadKey);
  const sessionKey = pollableSessionId(explicitSessionId, storedSessionId);
  const [sessions, setSessions] = React.useState<LiveBrowserSession[]>([]);
  const [showBrowser, setShowBrowser] = React.useState(true);
  const [link, setLink] = React.useState<(LiveBrowserLink & { id: string }) | null>(null);
  const [busy, setBusy] = React.useState<"watch" | "control" | "handback" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const seen = React.useRef<string | null>(null);
  // The canvas passes a new credentials object on every render. Keying the poll on it restarted the
  // poll on each render and dropped every answer before it arrived (staging, 2026-12-20), so the
  // poll keys on the token and reads the current object from a ref.
  const credsRef = React.useRef(creds);
  credsRef.current = creds;

  React.useEffect(() => {
    // No session yet: nothing to poll, and no request.
    if (!sessionKey) { setSessions([]); return; }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let outcome: "ok" | "unavailable" | "error" = "ok";
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        try { const listed = await listLiveBrowsers(spaceId, sessionKey, credsRef.current); if (!stopped) setSessions(listed.sessions ?? []); }
        catch (caught) {
          // A 404 means this session has no browser endpoint: back off instead of asking every few seconds.
          // The canvas keeps the last list; the next poll tries again.
          outcome = caught instanceof ApiError && caught.status === 404 ? "unavailable" : "error";
        }
      }
      if (!stopped) timer = setTimeout(poll, browserPollDelay(outcome));
    };
    void poll();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [spaceId, sessionKey, creds.sessionToken, creds.endUserId]);

  const current = pickLiveBrowser(sessions, Date.now());
  // A newly opened browser brings the browser view to the front, once.
  React.useEffect(() => {
    if (current && current.id !== seen.current) { seen.current = current.id; setShowBrowser(true); }
    if (link && (!current || current.id !== link.id)) setLink(null);
  }, [current, link]);

  const act = async (action: "watch" | "control" | "handback") => {
    if (!current || !sessionKey) return;
    setBusy(action); setError(null);
    try {
      const answer = await liveBrowserAction(spaceId, sessionKey, current.id, action, credsRef.current);
      if (action === "handback") setLink(null);
      else if (answer.live_view) setLink({ ...answer.live_view, id: current.id });
      const listed = await listLiveBrowsers(spaceId, sessionKey, credsRef.current).catch(() => null);
      if (listed) setSessions(listed.sessions ?? []);
    } catch (caught) { setError(liveBrowserError(caught)); }
    finally { setBusy(null); }
  };

  if (!current) return <>{fallback}</>;
  const controlling = current.control === "user" || link?.mode === "control";
  return (
    <div className="lbv" data-testid="live-browser-view">
      <div className="lbv-switch" role="tablist" aria-label="Main card">
        <button type="button" role="tab" aria-selected={showBrowser} className={showBrowser ? "on" : ""} onClick={() => setShowBrowser(true)}>Browser</button>
        <button type="button" role="tab" aria-selected={!showBrowser} className={!showBrowser ? "on" : ""} onClick={() => setShowBrowser(false)}>Brief</button>
      </div>
      {!showBrowser ? <div className="lbv-fallback">{fallback}</div> : (
        <div className="lbv-body">
          <div className="lbv-head">
            <div className="lbv-titles">
              <strong className="lbv-title">{current.title || host(current.url)}</strong>
              <span className="lbv-url">{current.url}</span>
            </div>
            <span className={`lbv-engine ${current.engine}`} title={current.engine === "chromium" ? "Full browser with a live picture" : "Light text reader without a picture"}>{engineLabel(current.engine)}</span>
          </div>
          {controlling ? (
            <div className="lbv-banner" role="status">
              <span>You have control of this page. The agent waits until you hand it back.</span>
              <button type="button" className="lp-cv-pill dark" disabled={busy !== null} onClick={() => void act("handback")}>{busy === "handback" ? "Handing back…" : "Hand back"}</button>
            </div>
          ) : (
            <div className="lbv-actions">
              <button type="button" className="lp-cv-pill" disabled={busy !== null} onClick={() => void act("watch")}>{busy === "watch" ? "Opening…" : link?.mode === "watch" ? "Refresh view" : "Watch live"}</button>
              <button type="button" className="lp-cv-pill dark" disabled={busy !== null} onClick={() => void act("control")}>{busy === "control" ? "Opening…" : "Take control"}</button>
            </div>
          )}
          {current.engine === "kitesurf" && !link ? <p className="lbv-note">The agent is reading this page in the fast reader, which has no picture. Watching opens it in Chromium.</p> : null}
          {error ? <p className="lbv-error" role="alert">{error}</p> : null}
          {link ? (
            <>
              {link.mode === "watch" && !link.readonly ? <p className="lbv-note">This view isn't locked to watching, so clicks here reach the page.</p> : null}
              <iframe className="lbv-frame" title={`Live view of ${current.title || host(current.url)}`} src={link.url} referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write" />
              <a className="lbv-open" href={link.url} target="_blank" rel="noreferrer noopener">Open the live view in a new tab</a>
            </>
          ) : controlling && current.control === "user" ? (
            <p className="lbv-note">Your live view link has closed. Take control again to reopen it, or hand back.</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
