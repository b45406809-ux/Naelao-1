"use client";

// The whole signed-in app: sidebar, one session, search.

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/shell";
import * as React from "react";
import { ActiveSpaceProvider } from "@/lib/active-space-context";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { PresentationProfileProvider } from "@/lib/presentation-profile";
import { useProduct } from "@/lib/product-context";
import { LogoTile } from "../avatar";
import { Button, FeedbackProvider, Loading } from "../kit";
import { parseRoute } from "../sessions";
import { useThemeMode } from "../theme";
import { IncidentBanner } from "./IncidentBanner";
import { NoSpace } from "./NoSpace";
import { SessionSkeleton, Shut, threadPath } from "./session-common";
import { ShellDataProvider, useShell } from "./ShellData";
import { Sidebar } from "./Sidebar";
import { useStarterInstall } from "../panels/work/starter-install";

// The chat and its pages are the bulk of the code, so they load beside the sidebar instead of before it. They are asked
// for as soon as this file runs, so they are normally here by the time the Spaces have loaded.
const loadSession = () => import("./Session");
const loadNewSession = () => import("./NewSession");
if (typeof window !== "undefined") { void loadSession().catch(() => {}); void loadNewSession().catch(() => {}); }
const BotSession = React.lazy(() => loadSession().then((m) => ({ default: m.BotSession })));
const ProjectSession = React.lazy(() => loadSession().then((m) => ({ default: m.ProjectSession })));
const ThreadByAddress = React.lazy(() => loadSession().then((m) => ({ default: m.ThreadByAddress })));
const NewSession = React.lazy(() => loadNewSession().then((m) => ({ default: m.NewSession })));
const Palette = React.lazy(() => import("./Palette").then((m) => ({ default: m.Palette })));

export function Shell() {
  useThemeMode();
  useVisibleHeight();
  const product = useProduct();
  const { isHydrated } = useProductAuth();
  const session = useSessionCredentials();
  return (
    <FeedbackProvider><ActiveSpaceProvider productSpaceId={product.space_id} session={session} authHydrated={isHydrated}><PresentationProfileProvider>
      <ShellDataProvider>{(gate) => gate.state === "ready" ? <App /> : gate.state === "error"
        ? <div className="n-page"><div className="n-page-card"><LogoTile size={40} /><h1>{t("gate.spacesFailed")}</h1><p className="n-lead">{gate.detail}</p>{gate.reference && <small className="n-grey">{t("notice.ref", { ref: gate.reference })}</small>}<Button tone="dark" size="big" onClick={gate.retry}>{t("common.tryAgain")}</Button></div></div>
        : <div className="n-page" role="status" aria-label={t("common.loading")}><span style={{ animation: "n-pulse 1.4s ease-in-out infinite" }}><LogoTile size={52} /></span></div>}</ShellDataProvider>
    </PresentationProfileProvider></ActiveSpaceProvider></FeedbackProvider>);
}

/** D22.W6: iOS lays the keyboard over the page, so while one is open the app is sized to what is still visible. */
function useVisibleHeight() {
  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const fit = () => {
      // Zooming in also shrinks the visual viewport; only a keyboard shrinks it at normal scale.
      if (viewport.scale > 1.01) return;
      const open = window.innerHeight - viewport.height > 120;
      root.classList.toggle("n-keyboard", open);
      if (open) { root.style.setProperty("--n-vvh", `${viewport.height}px`); root.style.setProperty("--n-vvt", `${viewport.offsetTop}px`); }
      else { root.style.removeProperty("--n-vvh"); root.style.removeProperty("--n-vvt"); }
    };
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    fit();
    return () => { viewport.removeEventListener("resize", fit); viewport.removeEventListener("scroll", fit); root.classList.remove("n-keyboard"); root.style.removeProperty("--n-vvh"); root.style.removeProperty("--n-vvt"); };
  }, []);
}

function App() {
  const { slug, route, space } = useShell();
  useStarterInstall();
  const [collapsed, setCollapsed] = React.useState(false);
  const [searching, setSearching] = React.useState(false);
  const foldKey = `naelao-sidebar-collapsed:${slug}`;
  React.useEffect(() => { try { setCollapsed(window.localStorage.getItem(foldKey) === "true"); } catch { /* open is fine */ } }, [foldKey]);
  React.useEffect(() => {
    const key = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setSearching((value) => !value); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  React.useEffect(() => setSearching(false), [route]);
  if (!space || !["active", "suspended"].includes(space.space_status)) return <NoSpace />;
  const view = parseRoute(route);
  return (
    <div className={`n-app ${view.kind === "home" ? "n-on-home" : "n-on-session"}`} id="app">
      <Sidebar collapsed={collapsed} onCollapse={(next) => { setCollapsed(next); try { window.localStorage.setItem(foldKey, String(next)); } catch { /* this page only */ } }} onSearch={() => setSearching(true)} />
      <main className="n-main" id="main"><Cookies /><React.Suspense fallback={view.kind === "home" || view.kind === "new" ? <div className="n-page"><Loading rows={4} /></div> : <SessionSkeleton />}><Screen /></React.Suspense></main>
      {searching && <React.Suspense fallback={null}><Palette onClose={() => setSearching(false)} /></React.Suspense>}
      <IncidentBanner />
    </div>);
}

function Screen() {
  const { route, space, spaceBot, botById, bots, projects, threads, threadsReady, go } = useShell();
  const view = parseRoute(route);
  // Opening a bot opens its latest session; its address then says which one.
  const latest = view.kind === "bot" && !view.threadId && !view.fresh && threadsReady ? threads.find((item) => item.project_id === view.botId) : undefined;
  React.useEffect(() => { if (latest) go(threadPath(latest, spaceBot?.id)); }, [latest, spaceBot?.id, go]);
  // The list of a new Space takes a moment; a bot is only gone once the lists are in.
  const [settled, setSettled] = React.useState(false);
  React.useEffect(() => { setSettled(false); const timer = window.setTimeout(() => setSettled(true), 6000); return () => window.clearTimeout(timer); }, [space?.id, route]);
  if (view.kind === "home" || view.kind === "new") return <NewSession />;
  if (view.kind === "missing") return <Shut title={st("shell.shut.missing")}>{st("shell.shut.missingBody")}</Shut>;
  if (view.kind === "space") return spaceBot ? <BotSession bot={spaceBot} threadId={view.threadId} today={!view.threadId && !view.fresh} /> : settled ? <Shut title={st("shell.shut.spaceBot")}>{st("shell.shut.reload")}</Shut> : <SessionSkeleton />;
  if (view.kind === "hash") return spaceBot ? <BotSession bot={spaceBot} hash={view.name} rest={view.rest} /> : settled ? <Shut title={st("shell.shut.spaceBot")}>{st("shell.shut.reload")}</Shut> : <SessionSkeleton />;
  if (view.kind === "thread") return <ThreadByAddress key={view.threadId} threadId={view.threadId} />;
  if (view.kind === "session") return <ThreadByAddress key={view.sessionId} sessionId={view.sessionId} />;
  if (view.kind === "project") {
    const project = projects.find((item) => item.id === view.projectId);
    return project ? <ProjectSession key={project.id} project={project} /> : settled ? <Shut title={st("shell.shut.project")}>{st("shell.shut.projectBody")}</Shut> : <SessionSkeleton />;
  }
  const bot = botById(view.botId);
  if (!bot) return settled || (bots.length > 0 && threadsReady) ? <Shut title={st("shell.shut.bot")}>{st("shell.shut.botBody")}</Shut> : <SessionSkeleton />;
  return latest ? <SessionSkeleton /> : <BotSession bot={bot} threadId={view.threadId} />;
}

/** Asked once, and only where the product sets cookies of others. */
function Cookies() {
  const { manifest, slug } = useShell();
  const consentKey = `naelao-cookie-consent:${slug}`;
  const [ask, setAsk] = React.useState(false);
  React.useEffect(() => { if (manifest?.legal?.cookie_policy === "third_party") { try { setAsk(!window.localStorage.getItem(consentKey)); } catch { setAsk(true); } } }, [manifest?.legal?.cookie_policy, consentKey]);
  return (
    <>
      {ask && <div className="n-toast" style={{ borderRadius: 20, alignItems: "center" }} role="region" aria-label={st("shell.cookies.label")}><span>{st(manifest?.legal?.tos_url ? "shell.cookies.both" : "shell.cookies.one").split(/(\{privacy\}|\{terms\})/).map((part, index) => part === "{privacy}" ? manifest?.legal?.privacy_policy_url ? <a key={index} href={manifest.legal.privacy_policy_url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline" }}>{st("shell.cookies.privacy")}</a> : st("shell.cookies.privacy") : part === "{terms}" ? <a key={index} href={manifest?.legal?.tos_url ?? ""} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline" }}>{st("shell.cookies.terms")}</a> : part)}</span><button type="button" onClick={() => { try { window.localStorage.setItem(consentKey, "accepted"); } catch { /* asked again next time */ } setAsk(false); }}>{st("shell.cookies.accept")}</button></div>}
    </>);
}
