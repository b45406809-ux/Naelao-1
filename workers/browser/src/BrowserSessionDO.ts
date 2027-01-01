import { DurableObject } from "cloudflare:workers";
import puppeteer from "@cloudflare/puppeteer";
import type { Browser, Page } from "@cloudflare/puppeteer";
import { mintInternalToken, readBoundedRequestBytes, RequestBodyTooLargeError, signInternalRequest, planLimitCheck } from "@naelao/http";
import { checkSsrf } from "@naelao/security";
import { assertBrowserAction, assertBrowserUrl, browserEngineFor, browserSubrequestAllowed, browserTextPage, isBrowserTrackerUrl, validateBrowserScope,
  type BrowserObservation, type BrowserRuntimeScope, type BrowserScopedAction } from "@naelao/agent-sdk";
import { BrowserActionJournal, browserActionLimitReached, browserErasureScope, browserSessionId, browserScreenshotPath, discardScreenshotWithCleanupIntent, sameBrowserOwner, selectBrowserEngineForSession,
  uploadScreenshotWithCleanupIntent, type BrowserSessionRecord } from "./browser-session-state.js";
import { cookiesForAuthorizedOrigins, localStorageForOrigin, profileOwner, sealProfile, openProfile, type WebsiteState } from "./website-profile.js";
import { boundedValues, collectBoundedFrameIds, redactObservationText } from "./browser-observation-bounds.js";
import { agentBlockedByUserControl, liveIndexName, LIVE_VIEW_LINK_MS, safeLiveViewUrl, USER_CONTROL_IDLE_MS, WATCH_IDLE_MS, type LiveSessionEntry } from "./browser-live.js";
import { traced, traceClass } from "../../../packages/tracing/src/index.js";
import { browserUseAllowed, recordBrowserTime } from "./browser-usage.js";

export interface BrowserEnv {
  ENVIRONMENT: string; PLATFORM_SECRET: string; PLATFORM_DB: D1Database; BROWSER?: Fetcher; BILLING_WORKER?: Fetcher;
  WEBSITE_PROFILE_DO?: DurableObjectNamespace;
  BROWSER_SESSION_DO?: DurableObjectNamespace; SPACES_WORKER?: Fetcher; BROWSER_ARTIFACTS?: R2Bucket;
  /** Per-Space session cap (D08b.4). Absent: no cap, the behaviour before admission existed. */
  BROWSER_ADMISSION_DO?: DurableObjectNamespace; BROWSER_SESSIONS_PER_SPACE?: string;
  /** D08b.M3.i: per-person list of watchable sessions. Absent: no live view, browsing unchanged. */
  BROWSER_LIVE_INDEX_DO?: DurableObjectNamespace;
}
export interface BrowserRequest {
  scope: BrowserRuntimeScope; url?: string; action?: BrowserScopedAction;
  /** Set only by the authenticated user sign-in route, never forwarded from model arguments. */
  humanLogin?: boolean;
  sensitiveNavigation?: boolean; secretValueUsed?: boolean;
  interactive?: boolean; visual?: boolean; pixelAccurate?: boolean; webgl?: boolean; path?: string;
  /** 1-based page of the page text to return (4,000 characters each). */
  page?: number;
  /** live_view only: true gives the person control of the page; false is a read-only watch link. */
  control?: boolean;
}
interface AXNode { backendDOMNodeId?: number; frameId?: string; role?: { value?: string }; name?: { value?: string }; properties?: Array<{ name: string; value?: { value?: unknown } }> }
interface ElementReference { backendNodeId: number; frameId: string; role: string; name: string }
const IDLE_MS = 120_000;
function pageAllowed(scope: BrowserRuntimeScope, url: string): boolean {
  try { assertBrowserUrl(scope, url); return true; } catch { return false; }
}
const RECORD = "browser-session";

/** One task-owned remote page. CDP/provider identifiers never cross the agent boundary. */
export class BrowserSessionDO extends DurableObject<BrowserEnv> {
  private browser: Browser | undefined;
  private pending = Promise.resolve();
  private cancelled = false;
  /** Queue position from the last refused admission, reported with `browser_capacity_queued`. */
  private queuePosition: number | undefined;

  override async fetch(request: Request): Promise<Response> {
    if (request.body && request.method !== "GET" && request.method !== "HEAD") {
      try { request = new Request(request, { body: await readBoundedRequestBytes(request, 1024 * 1024) }); }
      catch (error) {
        if (error instanceof RequestBodyTooLargeError) return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
        return Response.json({ error_code: "invalid_request_body" }, { status: 400 });
      }
    }
    let body: BrowserRequest;
    try { body = await request.json<BrowserRequest>(); validateBrowserScope(body.scope); }
    catch { return Response.json({ error_code: "browser_scope_invalid" }, { status: 400 }); }
    const method = new URL(request.url).pathname.split("/").pop() ?? "";
    const isClose = method === "close" || method === "cancel";
    let projectErasureExists = false;
    let projectErasureCheckComplete = true;
    if (body.scope.projectId) {
      try {
        const tombstone = await this.env.PLATFORM_DB.prepare(`SELECT status FROM workspace_erasure_tombstones
          WHERE tenant_id=? AND space_id=? AND project_id=? LIMIT 1`)
          .bind(body.scope.tenantId, body.scope.spaceId, body.scope.projectId).first<{ status: string }>();
        projectErasureExists = Boolean(tombstone);
      } catch {
        projectErasureCheckComplete = false;
        // Project-scoped browser sessions cannot be admitted while the authoritative erasure
        // ledger is unavailable. Close/cancel is still allowed so cleanup can finish.
        if (!isClose) return Response.json({ error_code: "workspace_erasure_state_unavailable" }, { status: 503 });
      }
      if (projectErasureExists && !isClose) {
        return Response.json({ error_code: "workspace_project_erased" }, { status: 410 });
      }
    }
    if (body.scope.projectId && !projectErasureExists && projectErasureCheckComplete) {
      const sessionId = await browserSessionId(body.scope);
      const at = new Date().toISOString();
      const registered = await this.env.PLATFORM_DB.prepare(`INSERT INTO workspace_browser_session_registry
        (session_id,tenant_id,space_id,project_id,actor_id,agent_id,run_id,browser_session_id,scope_json,first_seen_at,last_seen_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET scope_json=excluded.scope_json,last_seen_at=excluded.last_seen_at,last_erasure_error=NULL
        WHERE workspace_browser_session_registry.tenant_id=excluded.tenant_id
          AND workspace_browser_session_registry.space_id=excluded.space_id
          AND workspace_browser_session_registry.project_id=excluded.project_id
          AND workspace_browser_session_registry.actor_id=excluded.actor_id
          AND workspace_browser_session_registry.agent_id=excluded.agent_id
          AND workspace_browser_session_registry.run_id=excluded.run_id
          AND workspace_browser_session_registry.browser_session_id=excluded.browser_session_id`)
        .bind(sessionId, body.scope.tenantId, body.scope.spaceId, body.scope.projectId, body.scope.actorId,
          body.scope.agentId, body.scope.runId, body.scope.sessionId, JSON.stringify(browserErasureScope(body.scope)), at, at).run();
      if (!registered.meta.changes) return Response.json({ error_code: "browser_session_registry_conflict" }, { status: 503 });
    }
    // Cancellation must interrupt work, rather than sit behind the running navigation.
    if (isClose) {
      const record = await this.ctx.storage.get<BrowserSessionRecord>(RECORD);
      if (!record && await this.ctx.storage.get("closed")) return Response.json({ ok: true, session_id: body.scope.sessionId, status: "closed" });
      if (!record || !sameBrowserOwner(record.scope, body.scope)) return Response.json({ error_code: "browser_session_not_found" }, { status: 404 });
      await this.closeSession(record);
      return Response.json({ ok: true, session_id: body.scope.sessionId, status: "closed" });
    }
    const before = this.pending;
    let unlock!: () => void;
    this.pending = new Promise<void>(resolve => { unlock = resolve; });
    await before;
    try {
      if (await this.ctx.storage.get("closed")) throw new Error("browser_session_closed");
      await this.authorize(body.scope, method === "act" || (method === "live_view" && body.control === true) || method === "handback", body.humanLogin);
      const existing = await this.ctx.storage.get<BrowserSessionRecord>(RECORD);
      if (existing && (!sameBrowserOwner(existing.scope, body.scope) || existing.status !== "open" || existing.scope.expiresAt <= Date.now())) throw new Error("browser_session_closed");
      if (existing) {
        // A subsequent call may narrow a grant, but cannot extend its first scope or lifetime.
        if (body.scope.maxTier < (existing.engine === "chromium" ? 5 : 4) || existing.scope.authorizedOrigins.some(origin => !body.scope.authorizedOrigins.includes(origin))) throw new Error("browser_scope_changed");
        body.scope = { ...existing.scope, authorizedActions: existing.scope.authorizedActions.filter(action => body.scope.authorizedActions.includes(action)) };
      }
      if (method === "live_view") return Response.json({ ok: true, live_view: await this.liveView(existing, body) });
      if (method === "handback") return Response.json({ ok: true, result: await this.handBack(existing, body) });
      // The person has the page in the live view: the agent waits instead of acting under them.
      if (agentBlockedByUserControl(existing?.control ? "user" : undefined, method)) throw new Error("browser_user_in_control");
      if (method === "see") return await this.see(existing, body);
      if (method === "snapshot") {
        if (!existing?.observation || existing.observation.expiresAt <= Date.now()) throw new Error("browser_observation_stale");
        return Response.json({ ok: true, result: existing.observation, engine_used: existing.engine });
      }
      const result = await this.operate(existing, body, method);
      return Response.json({ ok: true, result, engine_used: result.engine });
    } catch (error) {
      const code = error instanceof Error ? error.message : "browser_operation_failed";
      // Do not expose provider stack traces, credentials or page contents in error messages.
      const safe = /^(?:browser_[a-z_]+|SSRF_blocked)$/.test(code) ? code : "browser_provider_error";
      if (safe === "browser_grant_revoked" || this.cancelled) {
        const record = await this.ctx.storage.get<BrowserSessionRecord>(RECORD);
        if (record) await this.closeSession(record).catch(() => undefined);
      }
      if (safe === "browser_capacity_queued") {
        // Every slot in this Space is busy: an honest wait with a place in line, not a failure.
        const position = this.queuePosition;
        this.queuePosition = undefined;
        return Response.json({ ok: false, error_code: safe, ...(position !== undefined ? { queue_position: position } : {}),
          message: `all browser sessions for this Space are busy${position !== undefined ? `; you are number ${position} in line` : ""}; retry shortly` },
          { status: 429, headers: { "retry-after": "5" } });
      }
      if (safe === "browser_usage_limit_reached") {
        return Response.json({ ok: false, error_code: safe, message: "the plan's usage is used up; it refills later, or buy more credits on the Usage page" }, { status: 402 });
      }
      const status = safe.includes("revoked") || safe.includes("authorized") || safe === "SSRF_blocked" ? 403 : safe.includes("reconciliation") || safe.includes("stale") || safe.includes("conflict") ? 409 : safe.includes("unavailable") ? 503 : 422;
      return Response.json({ ok: false, error_code: safe, message: safe.replaceAll("_", " ") }, { status, ...(status === 503 ? { headers: { "retry-after": "5" } } : {}) });
    } finally { unlock(); }
  }

  private async authorize(scope: BrowserRuntimeScope, mutation: boolean, humanLogin = false): Promise<void> {
    validateBrowserScope(scope);
    if (scope.connectionId) {
      if (!this.env.SPACES_WORKER) throw new Error("browser_authorization_unavailable");
      const checked = await traced(this.env.SPACES_WORKER).fetch(await signInternalRequest(new Request("http://spaces-worker/internal/website-connection-authorize", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": scope.tenantId,
          "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, scope.tenantId),
          "x-naelao-browser-human-login": humanLogin ? "true" : "false" }, body: JSON.stringify(scope),
      }), this.env.PLATFORM_SECRET));
      if (!checked.ok) throw new Error("browser_connection_revoked");
    }
    if (this.cancelled) throw new Error("browser_session_closed");
    if (!this.env.SPACES_WORKER) throw new Error("browser_authorization_unavailable");
    const headers = { "x-naelao-tenant-id": scope.tenantId, "x-naelao-user-id": scope.actorId,
      "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, scope.tenantId) };
    const response = await traced(this.env.SPACES_WORKER).fetch(await signInternalRequest(new Request("http://spaces-worker/spaces/" + encodeURIComponent(scope.spaceId) + "/members", { headers }), this.env.PLATFORM_SECRET));
    if (!response.ok) throw new Error("browser_grant_revoked");
    const members = await response.json<{ data?: Array<{ user_id: string; role: string }> }>();
    const member = members.data?.find(item => item.user_id === scope.actorId);
    if (!member || (mutation && !["owner", "admin", "editor", "operator", "member"].includes(member.role))) throw new Error("browser_grant_revoked");
    if (scope.projectId) {
      const project = await traced(this.env.SPACES_WORKER).fetch(await signInternalRequest(new Request("http://spaces-worker/spaces/" + encodeURIComponent(scope.spaceId) + "/projects/" + encodeURIComponent(scope.projectId) + "/assistant-access?user_id=" + encodeURIComponent(scope.actorId), { headers: { ...headers, "x-naelao-user-id": scope.actorId } }), this.env.PLATFORM_SECRET));
      if (!project.ok) throw new Error("browser_grant_revoked");
      const access = await project.json<{ effective_role?: string | null }>();
      const allowedRoles = mutation ? ["owner", "editor"] : ["owner", "editor", "viewer"];
      if (!allowedRoles.includes(access.effective_role ?? "")) throw new Error("browser_grant_revoked");
    }
  }

  private async operate(existing: BrowserSessionRecord | undefined, body: BrowserRequest, method: string): Promise<BrowserObservation> {
    if (!this.env.BROWSER) throw new Error("browser_provider_unavailable");
    if (!["navigate", "observe", "act"].includes(method)) throw new Error("browser_operation_invalid");
    if (method === "act" && (!existing?.observation || !body.action)) throw new Error("browser_observation_required");
    if (body.scope.connectionId) body.interactive = true;
    const visual = body.visual || body.pixelAccurate;
    const selected = browserEngineFor(body.scope, {
      ...(visual !== undefined ? { visual } : {}),
      ...(body.webgl !== undefined ? { webgl: body.webgl } : {}),
      ...(body.interactive !== undefined ? { persistentLogin: body.interactive } : {}),
    });
    const engine = selectBrowserEngineForSession(existing?.engine, selected.engine);
    const target = body.url ?? existing?.url;
    if (!target) throw new Error("browser_url_required");
    assertBrowserUrl(body.scope, target);
    const safety = await checkSsrf(target);
    if (safety.blocked) throw new Error("SSRF_blocked");
    if (method === "act" && existing?.engine !== "chromium") throw new Error("browser_interactive_observation_required");
    if (method === "act" && body.url && body.url !== existing?.url) throw new Error("browser_observation_stale");
    let record: BrowserSessionRecord = existing ?? { scope: body.scope, engine, status: "open", url: target, actions: 0, screenshots: [], lastUsedAt: Date.now() };
    // D08b.4: take (or renew) this session's slot in its Space before claiming an action or touching
    // the provider, so a queued call leaves no pending journal entry behind.
    const planSlot = existing ? existing.planSlot : await this.planSlot(body.scope);
    await this.admit(body.scope, planSlot);
    if (planSlot) record = { ...record, planSlot };
    if (!existing?.providerSessionId && !await browserUseAllowed(this.env, body.scope)) throw new Error("browser_usage_limit_reached");
    const journal = new BrowserActionJournal(this.ctx.storage);
    let claimed = false;
    if (body.action && method === "act") {
      const claim = await journal.claim(body.action);
      if (!claim.created) {
        if (claim.record.status === "committed" && claim.record.result) return claim.record.result;
        throw new Error("browser_action_reconciliation_required");
      }
      claimed = true;
      assertBrowserAction(body.scope, record.observation!, body.action);
      if (browserActionLimitReached(record.actions, 32)) throw new Error("browser_action_limit");
      record = { ...record, actions: record.actions + 1 };
    }
    // Persist ownership before allocating provider resources; alarms repair partial cleanup.
    await this.storeOpen(record);
    await this.ctx.storage.setAlarm(Math.min(body.scope.expiresAt, Date.now() + IDLE_MS));
    let browser: Browser | undefined;
    let completed = false;
    let pendingScreenshotPath: string | undefined;
    const changingEngine = record.engine !== engine;
    const startedAt = Date.now();
    try {
      const profile = body.scope.connectionId ? await this.profile(body.scope, "/load") : undefined;
      if (record.providerSessionId && record.engine === "chromium") {
        try { browser = await puppeteer.connect(this.env.BROWSER, record.providerSessionId); }
        catch { throw new Error("browser_provider_session_lost"); }
      } else {
        browser = await puppeteer.launch(this.env.BROWSER, engine === "kitesurf" ? { browser: "kitesurf" } : { keep_alive: 300_000 });
      }
      this.browser = browser;
      if (this.cancelled) throw new Error("browser_session_closed");
      const reconnecting = Boolean(record.providerSessionId && !changingEngine);
      if (engine === "chromium") {
        record = { ...record, engine, providerSessionId: browser.sessionId(), openedAt: record.openedAt ?? startedAt };
        await this.storeOpen(record);
      }
      const pages = await browser.pages();
      const page = pages[0] ?? await browser.newPage();
      for (const extra of pages.slice(1)) await extra.close();
      // This protocol owns one page. Downloads and popup windows are not granted actions.
      await page.setBypassServiceWorker(true);
      await page.evaluateOnNewDocument("Object.defineProperty(window,'open',{value:()=>null,writable:false,configurable:false});");
      browser.on("targetcreated", target => { void target.page().then(popup => popup && popup !== page ? popup.close() : undefined).catch(() => undefined); });
      const client = await page.createCDPSession();
      await client.send("Page.setDownloadBehavior", { behavior: "deny" });
      // All resources, frames and redirects are intercepted. Cross-origin assets require an
      // explicit host-approved origin; a page cannot expand the allowlist itself.
      let requests = 0, denied = false;
      await page.setRequestInterception(true);
      page.removeAllListeners("request");
      page.on("request", request => {
        void (async () => {
          // Known trackers are dropped without counting or failing the observation (D-061).
          if (isBrowserTrackerUrl(request.url()) && !request.isNavigationRequest()) { await request.abort("blockedbyclient"); return; }
          const requestNumber = ++requests;
          let allowed = !this.cancelled && browserSubrequestAllowed(body.scope, request.url(), requestNumber);
          if (allowed) {
            try { allowed = !(await checkSsrf(request.url())).blocked; }
            catch { allowed = false; }
          }
          if (allowed) await request.continue();
          else { denied = true; await request.abort("blockedbyclient"); }
        })().catch(() => { denied = true; void request.abort("blockedbyclient").catch(() => undefined); });
      });
      let restoreScriptId: string | undefined;
      if (!reconnecting && profile) {
        const allowedCookies = cookiesForAuthorizedOrigins(profile.cookies, body.scope.authorizedOrigins);
        if (allowedCookies.length) await page.setCookie(...allowedCookies as Parameters<Page["setCookie"]>);
        restoreScriptId = (await page.evaluateOnNewDocument((saved: Record<string, Array<[string,string]>>, readOrigin: string) => {
          const env = globalThis as unknown as {location: {origin: string}; localStorage: {setItem(key:string,value:string):void}};
          const entries = env.location.origin === readOrigin ? saved[env.location.origin] : undefined;
          if (entries) for (const [key, value] of entries) env.localStorage.setItem(key, value);
        }, profile.localStorage, new URL(target).origin)).identifier;
      }
      if (changingEngine && record.cookies?.length) await page.setCookie(...record.cookies as Parameters<Page["setCookie"]>);
      try {
        if (!reconnecting || method === "navigate" || changingEngine) await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
      } finally { if (restoreScriptId) await page.removeScriptToEvaluateOnNewDocument(restoreScriptId); }
      assertBrowserUrl(body.scope, page.url());
      if (method === "act") {
        await this.authorize(body.scope, true, body.humanLogin);
        if (body.scope.connectionId) await this.profile(body.scope, "/load");
        const action = body.action!;
        assertBrowserAction(body.scope, record.observation!, action);
        // A click or key press may start a main-frame navigation (form submit, search on Enter).
        // Wait for it to load before observing, so the result shows the page the action led to (D-062).
        let navigationStarted = false;
        const onNavigation = (request: { isNavigationRequest(): boolean; frame(): unknown }) => {
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigationStarted = true;
        };
        const navigation = action.type === "click" || action.type === "press"
          ? page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null) : undefined;
        page.on("request", onNavigation);
        if (action.type === "press") await page.keyboard.press(action.key!);
        else if (action.type === "scroll") await page.evaluate("window.scrollBy(" + JSON.stringify(action.x ?? 0) + "," + JSON.stringify(action.y ?? 0) + ")");
        else {
          const ref = await this.ctx.storage.get<ElementReference>("element:" + record.observation!.revision + ":" + action.handle);
          if (!ref) throw new Error("browser_observation_stale");
          const current = await client.send("Accessibility.getFullAXTree", { frameId: ref.frameId });
          const node = current.nodes.find(item => item.backendDOMNodeId === ref.backendNodeId);
          if (!node || node.role?.value !== ref.role || node.name?.value !== ref.name) throw new Error("browser_observation_stale");
          const resolved = await client.send("DOM.resolveNode", { backendNodeId: ref.backendNodeId });
          const objectId = resolved.object.objectId;
          if (!objectId) throw new Error("browser_observation_stale");
          try {
            const result = await client.send("Runtime.callFunctionOn", {
              objectId, returnByValue: true, userGesture: true,
              functionDeclaration: "function(kind,text,value){if(!this.isConnected||this.disabled||this.getAttribute('aria-disabled')==='true')throw Error('stale');if(kind==='click'){if(this.tagName==='A')this.target='_self';this.click();return true;}if(kind==='select'){if(this.tagName!=='SELECT')throw Error('type');this.value=value;}else{if(!['INPUT','TEXTAREA'].includes(this.tagName))throw Error('type');const proto=this.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;this.focus();Object.getOwnPropertyDescriptor(proto,'value').set.call(this,text);}this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));return true;}",
              arguments: [{ value: action.type }, { value: action.text ?? "" }, { value: action.value ?? "" }],
            });
            if (result.exceptionDetails) throw new Error("browser_action_failed");
          } finally { await client.send("Runtime.releaseObject", { objectId }).catch(() => undefined); }
        }
        if (navigation) {
          await new Promise(resolve => setTimeout(resolve, 150));
          if (navigationStarted) await navigation;
        }
        page.off("request", onNavigation);
      }
      // Let the page's initial subresources settle so a refused request is reported on every run,
      // not only when it fires before DOMContentLoaded (D-063). Refused requests count as settled.
      await page.waitForNetworkIdle({ idleTime: 250, timeout: 3_000 }).catch(() => undefined);
      if (denied) throw new Error("browser_network_policy_denied");
      await this.authorize(body.scope, false, body.humanLogin);
      const latest = await this.ctx.storage.get<BrowserSessionRecord>(RECORD);
      if (this.cancelled || latest?.status !== "open") throw new Error("browser_session_closed");
      const redactionOwner = profileOwner(body.scope)+":"+body.scope.sessionId;
      const sealedRedactions = await this.ctx.storage.get<Awaited<ReturnType<typeof sealProfile>>>("secret-redactions");
      const redactions = sealedRedactions ? (await openProfile(this.env.PLATFORM_SECRET,redactionOwner,sealedRedactions)).cookies.filter((x):x is string=>typeof x==="string") : [];
      const usedSecret=body.secretValueUsed ? body.sensitiveNavigation?body.url:body.action?.text : undefined;
      if(usedSecret&&!redactions.includes(usedSecret)) {
        if(redactions.length>=16)throw new Error("browser_secret_redaction_limit");
        redactions.push(usedSecret);
        await this.ctx.storage.put("secret-redactions",await sealProfile(this.env.PLATFORM_SECRET,redactionOwner,{cookies:redactions,localStorage:{}}));
      }
      const scrub=(value:string)=>redactObservationText(value,redactions);
      const revision = crypto.randomUUID();
      const textPage = browserTextPage(scrub(String(await page.evaluate("document.body?.innerText || ''"))), body.page ?? 1);
      const observation: BrowserObservation = { schema: 1, sessionId: body.scope.sessionId, revision, engine,
        url: body.sensitiveNavigation || record.sensitiveNavigation ? new URL(page.url()).origin+new URL(page.url()).pathname : scrub(page.url()), title: scrub(await page.title()), text: textPage.text, textPage: { page: textPage.page, pages: textPage.pages },
        elements: [], untrusted: true, capturedAt: Date.now(), expiresAt: Math.min(body.scope.expiresAt, Date.now() + 30_000),
        features: { interactive: engine === "chromium", pixelAccurate: engine === "chromium", persistentLogin: engine === "chromium" } };
      const tree = await client.send("Page.getFrameTree");
      const frames = collectBoundedFrameIds(tree.frameTree);
      const elements = [] as BrowserObservation["elements"][number][];
      let visitedAccessibilityNodes = 0;
      for (const frameId of frames) {
        let nodes: AXNode[];
        try { nodes = (await client.send("Accessibility.getFullAXTree", { frameId })).nodes as AXNode[]; }
        catch { continue; } // Unsupported cross-process frames are never represented as actionable.
        const nodeBudget = Math.min(2048, 8192 - visitedAccessibilityNodes);
        for (const node of boundedValues(nodes, nodeBudget)) {
          visitedAccessibilityNodes++;
          if (elements.length >= 80) break;
          if (!node.backendDOMNodeId) continue;
          const role = String(node.role?.value ?? ""), name = scrub(String(node.name?.value ?? "")).slice(0, 256);
          const kinds: Array<"click" | "type" | "select"> = role === "textbox" || role === "searchbox" ? ["type"] : role === "combobox" ? ["select"] : ["button", "link", "checkbox", "radio", "menuitem"].includes(role) ? ["click"] : [];
          if (!kinds.length) continue;
          const handle = "e" + elements.length;
          elements.push({ handle, role, name, frameId, enabled: !node.properties?.some(item => item.name === "disabled" && item.value?.value === true), permittedActions: kinds.filter(kind => body.scope.authorizedActions.includes(kind)) });
          await this.ctx.storage.put("element:" + revision + ":" + handle, { backendNodeId: node.backendDOMNodeId, frameId, role, name: String(node.name?.value ?? "").slice(0,256) } satisfies ElementReference);
        }
        if (elements.length >= 80 || visitedAccessibilityNodes >= 8192) break;
      }
      observation.elements = elements;
      // Secret-filling sessions use redacted DOM observations. Reopen the saved account
      // after verification to resume screenshots without exposing a visible OTP field.
      if (body.visual && redactions.length === 0) {
        if (record.screenshots.length >= 8 && this.env.BROWSER_ARTIFACTS) {
          const old = record.screenshots[0]!;
          await discardScreenshotWithCleanupIntent(this.ctx.storage, old, () => this.env.BROWSER_ARTIFACTS!.delete(old));
          record.screenshots = record.screenshots.filter(path => path !== old);
        }
        if (!this.env.BROWSER_ARTIFACTS) throw new Error("browser_artifact_storage_unavailable");
        const bytes = await page.screenshot({ type: "png", fullPage: false });
        if (bytes.byteLength > 4 * 1024 * 1024) throw new Error("browser_screenshot_limit");
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        const path = browserScreenshotPath(body.scope, revision);
        pendingScreenshotPath = path;
        await uploadScreenshotWithCleanupIntent(this.ctx.storage, record, path,
          () => this.env.BROWSER_ARTIFACTS!.put(path, bytes, { httpMetadata: { contentType: "image/png" } }),
          () => this.env.BROWSER_ARTIFACTS!.delete(path));
        observation.screenshot = { path, mimeType: "image/png", bytes: bytes.byteLength, sha256: hash };
      }
      if (body.scope.connectionId) {
        const cookies = (await client.send("Network.getAllCookies")).cookies;
        const localStorage = { ...(profile?.localStorage ?? {}) };
        const currentOrigin = new URL(page.url()).origin;
        localStorage[currentOrigin] = await page.evaluate(() => Object.entries((globalThis as unknown as {localStorage: Record<string,string>}).localStorage));
        await this.profile(body.scope, "/save", { cookies, localStorage });
      }
      if (record.observation) {
        await this.ctx.storage.delete(record.observation.elements.map(element => "element:" + record.observation!.revision + ":" + element.handle));
      }
      record = { ...record, ...(body.sensitiveNavigation?{sensitiveNavigation:true}:{}), engine, observation, url: observation.url,
        ...(observation.screenshot ? { lastScreenshot: observation.screenshot } : {}), cookies: engine === "kitesurf" ? await page.cookies() : [],
        ...(engine === "chromium" ? { providerSessionId: browser.sessionId() } : {}), lastUsedAt: Date.now() };
      await this.storeOpen(record);
      pendingScreenshotPath = undefined;
      await this.indexLive(record);
      await this.ctx.storage.setAlarm(Math.min(record.scope.expiresAt, Date.now() + IDLE_MS));
      if (claimed) await journal.finish(body.action!.actionId, observation);
      await client.detach();
      completed = true;
      return observation;
    } catch (error) {
      if (pendingScreenshotPath && this.env.BROWSER_ARTIFACTS) {
        await discardScreenshotWithCleanupIntent(this.ctx.storage, pendingScreenshotPath,
          () => this.env.BROWSER_ARTIFACTS!.delete(pendingScreenshotPath!)).catch(() => undefined);
      }
      if (claimed) await journal.finish(body.action!.actionId);
      throw error;
    } finally {
      this.browser = undefined;
      if (browser) {
        if (engine === "chromium" && !this.cancelled && completed) await browser.disconnect().catch(() => undefined);
        else await browser.close().catch(() => undefined);
        // A read-only page is closed after each call, so its time is this call's.
        if (engine !== "chromium") await recordBrowserTime(this.env, body.scope, startedAt, Date.now() - startedAt);
      }
    }
  }

  private async profile(scope: BrowserRuntimeScope, operation: string, state?: WebsiteState): Promise<WebsiteState | undefined> {
    if (!this.env.WEBSITE_PROFILE_DO) throw new Error("browser_profile_unavailable");
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(profileOwner(scope))))].map(x => x.toString(16).padStart(2, "0")).join("");
    const stub = this.env.WEBSITE_PROFILE_DO.get(this.env.WEBSITE_PROFILE_DO.idFromName(digest));
    const response = await traced(stub).fetch(new Request("http://profile" + operation, { method: "POST", body: JSON.stringify({ scope, state }) }));
    if (!response.ok) { const error = await response.json<{error_code: string}>(); throw new Error(error.error_code); }
    return (await response.json<{ state?: WebsiteState }>()).state;
  }

  private async storeOpen(record: BrowserSessionRecord): Promise<void> {
    await this.ctx.storage.transaction(async storage => {
      const current = await storage.get<BrowserSessionRecord>(RECORD);
      if (this.cancelled || current?.status === "closed") throw new Error("browser_session_closed");
      await storage.put(RECORD, record);
    });
  }

  private async see(record: BrowserSessionRecord | undefined, body: BrowserRequest): Promise<Response> {
    const screenshot = record?.observation?.screenshot ?? record?.lastScreenshot;
    // The newest screenshot stays viewable after a later text-only observation, while it is still
    // one of this session's kept screenshots (older ones are deleted after eight).
    if (!record || !screenshot || !record.screenshots.includes(screenshot.path) || !this.env.BROWSER_ARTIFACTS) throw new Error("browser_screenshot_not_found");
    if (body.path && body.path !== "latest" && body.path !== screenshot.path) throw new Error("browser_screenshot_not_authorized");
    const object = await this.env.BROWSER_ARTIFACTS.get(screenshot.path);
    if (!object || object.size > 4 * 1024 * 1024) throw new Error("browser_screenshot_not_found");
    const bytes = new Uint8Array(await object.arrayBuffer());
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    if (bytes.byteLength !== screenshot.bytes || digest !== screenshot.sha256) throw new Error("browser_screenshot_integrity_failed");
    // Binary vision is intentionally separate from browse text/observations. Return the exact
    // bounded bytes whose length and digest were checked, rather than streaming a second read.
    return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "no-store", "x-browser-engine": record.engine } });
  }

  private async liveIndex(scope: BrowserRuntimeScope, operation: "/upsert" | "/remove", body: unknown): Promise<void> {
    if (!this.env.BROWSER_LIVE_INDEX_DO) return;
    const stub = this.env.BROWSER_LIVE_INDEX_DO.get(this.env.BROWSER_LIVE_INDEX_DO.idFromName(liveIndexName(scope)));
    await traced(stub).fetch(new Request("http://browser-live" + operation, { method: "POST", body: JSON.stringify(body) }));
  }

  /** Lists this session for its owner's live view. Best effort: browsing never fails on the index. */
  private async indexLive(record: BrowserSessionRecord): Promise<void> {
    const entry: LiveSessionEntry = { id: await browserSessionId(record.scope), scope: record.scope, url: record.observation?.url ?? record.url,
      title: (record.observation?.title ?? "").slice(0, 200), engine: record.engine, control: record.control ? "user" : "agent", updatedAt: Date.now() };
    await this.liveIndex(record.scope, "/upsert", { entry }).catch(() => undefined);
  }

  /**
   * D08b.M3.i: a signed Cloudflare live view link for the page. Watching or taking control is a visual
   * need, so a Kitesurf session climbs to Browser Run Chromium first (the ladder never comes back
   * down). A watch link is read-only; a control link lets the person act, and the agent's own
   * navigate/observe/act wait with browser_user_in_control until they hand back.
   */
  private async liveView(existing: BrowserSessionRecord | undefined, body: BrowserRequest): Promise<Record<string, unknown>> {
    if (!this.env.BROWSER) throw new Error("browser_provider_unavailable");
    if (!existing || existing.status !== "open") throw new Error("browser_session_closed");
    let record = existing;
    let promoted = false;
    if (record.engine !== "chromium" || !record.providerSessionId) {
      if (body.scope.maxTier < 5) throw new Error("browser_live_view_requires_chromium");
      const { url: _url, action: _action, ...rest } = body;
      await this.operate(record, { ...rest, pixelAccurate: true, visual: false }, "observe");
      record = (await this.ctx.storage.get<BrowserSessionRecord>(RECORD))!;
      promoted = true;
      if (record?.engine !== "chromium" || !record.providerSessionId) throw new Error("browser_live_view_requires_chromium");
    }
    const control = body.control === true;
    let browser: Browser | undefined;
    let url: string;
    let readonly = !control;
    try {
      try { browser = await puppeteer.connect(this.env.BROWSER, record.providerSessionId!); }
      catch { throw new Error("browser_provider_session_lost"); }
      const page = (await browser.pages())[0];
      if (!page) throw new Error("browser_provider_session_lost");
      const cdp = await page.createCDPSession() as unknown as { send(method: string, params: Record<string, unknown>): Promise<{ devtoolsFrontendUrl?: unknown }>; detach(): Promise<void> };
      const request = { mode: "tab", expiresInMs: LIVE_VIEW_LINK_MS };
      let live: { devtoolsFrontendUrl?: unknown };
      try { live = await cdp.send("Cloudflare.getLiveView", readonly ? { ...request, guardrails: { mode: "readonly" } } : request); }
      catch {
        if (!readonly) throw new Error("browser_live_view_unavailable");
        // A provider without read-only guardrails still gives a working view; the canvas says so.
        live = await cdp.send("Cloudflare.getLiveView", request).catch(() => { throw new Error("browser_live_view_unavailable"); });
        readonly = false;
      }
      url = safeLiveViewUrl(live.devtoolsFrontendUrl);
      await cdp.detach().catch(() => undefined);
    } finally { if (browser) await browser.disconnect().catch(() => undefined); }
    const now = Date.now();
    if (control) {
      record = { ...record, control: { holder: "user", since: now }, lastUsedAt: now };
      await this.storeOpen(record);
      await this.ctx.storage.setAlarm(Math.min(record.scope.expiresAt, now + USER_CONTROL_IDLE_MS));
    } else {
      // The agent may be done with the page, but the person has just opened it to watch.
      await this.ctx.storage.setAlarm(Math.min(record.scope.expiresAt, now + WATCH_IDLE_MS));
    }
    await this.indexLive(record);
    return { url, mode: control ? "control" : "watch", readonly, engine: "chromium", session_id: record.scope.sessionId,
      expires_at: now + LIVE_VIEW_LINK_MS, session_expires_at: record.scope.expiresAt,
      ...(promoted ? { promoted: true, escalation_reason: "live_view_requested" } : {}) };
  }

  /** Ends the person's control and gives the agent a fresh observation of where they left the page. */
  private async handBack(existing: BrowserSessionRecord | undefined, body: BrowserRequest): Promise<BrowserObservation> {
    if (!existing || existing.status !== "open") throw new Error("browser_session_closed");
    const record: BrowserSessionRecord = { ...existing, lastUsedAt: Date.now() };
    delete record.control;
    await this.storeOpen(record);
    const { url: _url, action: _action, control: _control, ...rest } = body;
    // The person may have left the page on a site this task may not use. A failed Chromium operation
    // closes the provider session, so check where the page is first and return to the task's page.
    let current: string | undefined;
    if (this.env.BROWSER && record.providerSessionId) {
      const browser = await puppeteer.connect(this.env.BROWSER, record.providerSessionId).catch(() => undefined);
      if (browser) {
        try { current = (await browser.pages())[0]?.url(); }
        finally { await browser.disconnect().catch(() => undefined); }
      }
    }
    if (current && !pageAllowed(record.scope, current)) return this.operate(record, { ...rest, url: record.url }, "navigate");
    return this.operate(record, rest, "observe");
  }

  private async planSlot(scope: BrowserRuntimeScope): Promise<{ account: string; limit: number } | undefined> {
    const answer = await planLimitCheck(this.env.BILLING_WORKER, this.env.PLATFORM_SECRET, scope.tenantId, scope.spaceId, "browsers");
    return answer ? { account: answer.account, limit: answer.limit } : undefined;
  }

  private async admission(scope: BrowserRuntimeScope, operation: "/acquire" | "/release", account?: { account: string; limit: number }): Promise<Response | undefined> {
    if (!this.env.BROWSER_ADMISSION_DO) return undefined;
    const name = account ? `admission:${scope.tenantId}:account:${account.account}` : `admission:${scope.tenantId}:${scope.spaceId}`;
    const stub = this.env.BROWSER_ADMISSION_DO.get(this.env.BROWSER_ADMISSION_DO.idFromName(name));
    return traced(stub).fetch(new Request(`http://browser-admission${operation}`, { method: "POST",
      body: JSON.stringify({ holder: this.ctx.id.toString(), lease_ms: IDLE_MS + 60_000, ...(account ? { cap: account.limit } : {}) }) }));
  }

  /** The account's slot first, then the Space's: a caller waiting on its plan holds nothing in the Space. */
  private async admit(scope: BrowserRuntimeScope, planSlot?: { account: string; limit: number }): Promise<void> {
    if (planSlot) await this.take(scope, planSlot);
    await this.take(scope);
  }

  private async take(scope: BrowserRuntimeScope, account?: { account: string; limit: number }): Promise<void> {
    let response: Response | undefined;
    try { response = await this.admission(scope, "/acquire", account); }
    catch { throw new Error("browser_capacity_unavailable"); }
    if (!response || response.ok) return;
    const refusal = await response.json<{ error_code?: string; position?: number }>().catch(() => ({} as { error_code?: string; position?: number }));
    if (refusal.error_code === "browser_capacity_queued") {
      this.queuePosition = typeof refusal.position === "number" ? refusal.position : undefined;
      throw new Error("browser_capacity_queued");
    }
    throw new Error("browser_capacity_unavailable");
  }

  private async closeSession(record: BrowserSessionRecord): Promise<void> {
    this.cancelled = true;
    await this.ctx.storage.put(RECORD, { ...record, status: "closed", cookies: [] });
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    if (this.browser) await this.browser.close();
    else if (record.providerSessionId && this.env.BROWSER) {
      const active = await puppeteer.sessions(this.env.BROWSER);
      if (active.some(session => session.sessionId === record.providerSessionId)) {
        const browser = await puppeteer.connect(this.env.BROWSER, record.providerSessionId);
        await browser.close();
      }
    }
    // The provider drops a session nobody uses, so idle time past the longest hold is not charged.
    if (record.openedAt) await recordBrowserTime(this.env, record.scope, record.openedAt,
      Math.min(Date.now(), record.lastUsedAt + USER_CONTROL_IDLE_MS) - record.openedAt);
    if (record.screenshots.length && this.env.BROWSER_ARTIFACTS) await this.env.BROWSER_ARTIFACTS.delete(record.screenshots);
    if (record.observation) await this.ctx.storage.delete(record.observation.elements.map(element => "element:" + record.observation!.revision + ":" + element.handle));
    if (record.scope.connectionId) await this.profile(record.scope, "/release").catch(() => undefined);
    await this.admission(record.scope, "/release").catch(() => undefined);
    if (record.planSlot) await this.admission(record.scope, "/release", record.planSlot).catch(() => undefined);
    await this.liveIndex(record.scope, "/remove", { id: await browserSessionId(record.scope) }).catch(() => undefined);
    // Browser action records may contain prior page observations, and element handles are
    // provider-local state. After provider/R2 cleanup succeeds, purge every key and retain only
    // a non-sensitive tombstone so a stale session cannot be reopened under the same ID.
    const closedAt = new Date().toISOString();
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put("closed", true);
    await this.ctx.storage.deleteAlarm();
    if (record.scope.projectId) await this.env.PLATFORM_DB.prepare(`UPDATE workspace_browser_session_registry SET closed_at=?,last_seen_at=?
      WHERE session_id=? AND project_id=?`).bind(closedAt, closedAt, await browserSessionId(record.scope), record.scope.projectId).run();
  }
  override async alarm(): Promise<void> {
    const record = await this.ctx.storage.get<BrowserSessionRecord>(RECORD);
    if (record) await this.closeSession(record);
  }
}
traceClass(BrowserSessionDO);
