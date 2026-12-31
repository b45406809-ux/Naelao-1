"use client";

import * as React from "react";
import { t } from "@/lib/i18n/screens/machines";
import { liveBrowserAction, listLiveBrowsers, type LiveBrowserLink, type LiveBrowserSession, type SessionCredentials } from "@/lib/api";
import { ApiError } from "@/lib/request";
import { Button, Note, Segment } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { browserPollDelay, browserProblem, hostOf, recentBrowsers } from "./machines";

/** The browsers bots have open for this person. The server answers per person and Space, so any of their chats will do to ask. */
export function useLiveBrowsers(spaceId: string, session: SessionCredentials, chatId?: string | null) {
  const { threads } = useShell();
  const askWith = chatId ?? threads.find((thread) => thread.session_id)?.session_id ?? null;
  const [all, setAll] = React.useState<LiveBrowserSession[] | null>(null);
  const refresh = React.useCallback(async () => {
    if (!askWith) { setAll([]); return "ok" as const; }
    try { setAll((await listLiveBrowsers(spaceId, askWith, session)).sessions ?? []); return "ok" as const; }
    catch (cause) { setAll((now) => now ?? []); return cause instanceof ApiError && cause.status === 404 ? "unavailable" as const : "error" as const; }
  }, [spaceId, askWith, session]);
  React.useEffect(() => {
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const outcome = document.visibilityState === "visible" ? await refresh() : "ok";
      if (!stopped) timer = setTimeout(() => void poll(), browserPollDelay(outcome));
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [refresh]);
  return { open: all ? recentBrowsers(all, Date.now()) : null, askWith, refresh };
}

/** Watch the page a bot is on, or take it over. Its bot waits until the page is handed back. */
export function LiveBrowsers({ spaceId, session, live, big }: { spaceId: string; session: SessionCredentials; live: ReturnType<typeof useLiveBrowsers>; big?: boolean }) {
  const [picked, setPicked] = React.useState("");
  const [link, setLink] = React.useState<(LiveBrowserLink & { id: string }) | null>(null);
  const [busy, setBusy] = React.useState<"watch" | "control" | "handback" | null>(null);
  const [error, setError] = React.useState("");
  const open = live.open ?? [];
  const current = open.find((item) => item.id === picked) ?? open[0];
  React.useEffect(() => { if (link && link.id !== current?.id) setLink(null); }, [link, current?.id]);
  if (!current || !live.askWith) return null;
  const act = async (action: "watch" | "control" | "handback") => {
    setBusy(action); setError("");
    try {
      const answer = await liveBrowserAction(spaceId, live.askWith!, current.id, action, session);
      if (action === "handback") setLink(null); else if (answer.live_view) setLink({ ...answer.live_view, id: current.id });
      await live.refresh();
    } catch (cause) { setError(browserProblem(cause)); } finally { setBusy(null); }
  };
  const yours = current.control === "user" || link?.mode === "control";
  const name = current.title || hostOf(current.url);
  return (
    <div className="n-stack" style={{ gap: 10 }}>
      {open.length > 1 && <Segment label={t("machines.openBrowsers")} value={current.id} onChange={setPicked} options={open.map((item) => ({ value: item.id, label: hostOf(item.url) }))} />}
      <section aria-label={t("machines.browserOn", { name })} style={{ border: "1px solid var(--line)", borderRadius: 22, overflow: "hidden" }}>
        <div className="n-line" style={{ padding: "10px 14px", background: "var(--soft)" }}>
          <i aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: yours ? "var(--ring-run)" : "var(--ring-done)" }} />
          <span className="n-row-text"><strong style={{ overflowWrap: "anywhere" }}>{yours ? t("machines.youHave", { name }) : t("machines.botIsOn", { name })}</strong><span className="n-row-sub">{yours ? t("machines.botWaitsBack") : hostOf(current.url)}</span></span>
          <span className="n-actions">
            {yours ? <><Button tone="dark" busy={busy === "handback"} disabled={busy !== null} onClick={() => void act("handback")}>{t("machines.handBack")}</Button>{!link && <Button tone="line" busy={busy === "control"} disabled={busy !== null} onClick={() => void act("control")}>{t("machines.openAgain")}</Button>}</>
              : <><Button tone={link ? "quiet" : "line"} busy={busy === "watch"} disabled={busy !== null} onClick={() => void act("watch")}>{link ? t("machines.refresh") : t("machines.watch")}</Button><Button tone="line" busy={busy === "control"} disabled={busy !== null} onClick={() => void act("control")}>{t("machines.takeControl")}</Button></>}
          </span>
        </div>
        {link && <iframe title={t("machines.liveViewOf", { name })} src={link.url} referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write" style={{ display: "block", width: "100%", height: big ? "min(68vh, 640px)" : 320, border: 0, background: "var(--card)" }} />}
      </section>
      {error && <Note tone="bad">{error}</Note>}
      {!link && !yours && current.engine === "kitesurf" && <span className="n-small n-grey">{t("machines.noPicture")}</span>}
      {link && !yours && !link.readonly && <span className="n-small n-grey">{t("machines.clicksReach")}</span>}
      {link && <a className="n-link" style={{ alignSelf: "flex-start" }} href={link.url} target="_blank" rel="noreferrer noopener">{t("machines.openNewTab")}</a>}
    </div>
  );
}
