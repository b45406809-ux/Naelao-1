"use client";

import * as React from "react";
import { normalizeAppToolResult, parseCanvasMessage, type AppToolResult } from "@naelao/agent-sdk";
import { registerAppTools } from "@/lib/app-tools";
import { isUncertainBusinessActionFailure, parseBusinessActionList, type BusinessActionDefinition } from "@/components/BusinessActionsPanel";
import { Button } from "@naelao/ui";
import { callProjectExtensionBusinessAction, callProjectExtensionCanvasGadgetRead, callProjectExtensionSettings, callSpaceSharedExtensionApi,
  callSpaceSharedExtensionBusinessAction, callSpaceSharedExtensionOperation, type SessionCredentials, type SpaceExtensionHostCapability } from "@/lib/api";

export interface CanvasBusinessActionReview {
  appId: string;
  action: BusinessActionDefinition;
  input: Record<string, unknown>;
}

export function prepareCanvasBusinessActionReview(appId: unknown, actionId: unknown, input: unknown, allowedApps: string[], actions: BusinessActionDefinition[]): CanvasBusinessActionReview {
  if (typeof appId !== "string" || !/^[a-z][a-z0-9_-]{1,63}$/.test(appId) || !allowedApps.includes(appId))
    throw new Error("business_action_app_not_allowed");
  if (typeof actionId !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(actionId))
    throw new Error("business_action_id_invalid");
  const action = actions.find(candidate => candidate.id === actionId);
  if (!action) throw new Error("business_action_not_available");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("business_action_input_invalid");
  let encoded: string;
  try { encoded = JSON.stringify(input); } catch { throw new Error("business_action_input_invalid"); }
  if (new TextEncoder().encode(encoded).byteLength > 64_000) throw new Error("business_action_input_too_large");
  let normalized: unknown;
  try { normalized = JSON.parse(encoded); } catch { throw new Error("business_action_input_invalid"); }
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) throw new Error("business_action_input_invalid");
  return { appId, action, input: normalized as Record<string, unknown> };
}

export function MicroAppCanvas({ spaceId, appId, projectId = appId, projectScoped = false, extensionInstallationId, extensionCanvasId, readableGadgets = [],
  businessActionApps, session, capabilities = [], onAction }: { spaceId: string; appId: string; projectId?: string; projectScoped?: boolean; extensionInstallationId?: string;
  extensionCanvasId?: string; readableGadgets?: Array<{ gadgetId: string; tables: string[] }>; businessActionApps?: string[]; session?: SessionCredentials;
  capabilities?: string[]; onAction(action: string, payload?: Record<string, unknown>, requestId?: string): void }) {
  const frame = React.useRef<HTMLIFrameElement>(null);
  const businessActionRequests = React.useRef(new Set<string>());
  const pendingBusinessActionRef = React.useRef<CanvasBusinessActionReview & { requestId: string; scopeKey: string } | null>(null);
  const businessActionApprovalActive = React.useRef(false);
  const confirmingBusinessActionRef = React.useRef(false);
  const [pendingBusinessAction, setPendingBusinessAction] = React.useState<CanvasBusinessActionReview & { requestId: string; scopeKey: string } | null>(null);
  const [uncertainBusinessAction, setUncertainBusinessAction] = React.useState(false);
  const [confirmingBusinessAction, setConfirmingBusinessAction] = React.useState(false);
  const cancelBusinessActionButton = React.useRef<HTMLButtonElement>(null);
  const scopeKey = JSON.stringify([spaceId, appId, projectId, projectScoped, session?.sessionToken ?? null]);
  const scopeKeyRef = React.useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  // App tools this micro-app declared for the chat bot, and the calls waiting on the app's answer.
  const appToolCalls = React.useRef(new Map<string, (result: AppToolResult) => void>());

  const sendBusinessActionResult = React.useCallback((requestId: string, ok: boolean, value: unknown) => {
    let result = value;
    let success = ok;
    let error: string | undefined;
    if (ok) {
      try {
        const encoded = JSON.stringify(value);
        if (new TextEncoder().encode(encoded).byteLength > 64_000) {
          // The operation already returned success. Never report an oversized result as a failed
          // write because an extension might retry a mutation that has committed.
          result = { status: "completed", result_omitted: true, error_code: "business_action_result_too_large" };
        }
        else result = JSON.parse(encoded) as unknown;
      } catch { success = false; error = "business_action_result_invalid"; }
    } else error = typeof value === "string" ? value.slice(0, 200) : "business_action_request_failed";
    frame.current?.contentWindow?.postMessage({ type: "naelao.extension.business-action.result", id: requestId,
      ok: success, ...(success ? { result } : { error }) }, "*");
  }, []);
  const src = projectScoped
    ? `/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appId)}/app`
    : `/spaces/${encodeURIComponent(spaceId)}/apps/${encodeURIComponent(appId)}/app`;
  React.useEffect(() => {
    let unregisterAppTools: () => void = () => undefined;
    const pendingAppToolCalls = appToolCalls.current;
    const runInApp = (name: string, args: Record<string, unknown>) => new Promise<AppToolResult>((resolve) => {
      const id = crypto.randomUUID();
      pendingAppToolCalls.set(id, resolve);
      frame.current?.contentWindow?.postMessage({ type: "naelao.app-tool.call", id, name, args }, "*");
    });
    const receive = (event: MessageEvent) => {
      // A sandbox without allow-same-origin intentionally has a null origin. Source identity is
      // therefore the security boundary; messages from any other window are ignored.
      if (event.source !== frame.current?.contentWindow || event.origin !== "null") return;
      const rpc = event.data as { type?: unknown; id?: unknown; method?: unknown; path?: unknown; query?: unknown; body?: unknown };
      const operation = event.data as { type?: unknown; id?: unknown; capability?: unknown; input?: unknown };
      const gadgetRead = event.data as { type?: unknown; id?: unknown; gadgetId?: unknown; operation?: unknown; table?: unknown; recordId?: unknown; limit?: unknown };
      const businessAction = event.data as { type?: unknown; id?: unknown; appId?: unknown; operation?: unknown; actionId?: unknown; input?: unknown };
      const appToolMessage = event.data as { type?: unknown; id?: unknown; tools?: unknown; ok?: unknown; output?: unknown; error?: unknown };
      if (appToolMessage?.type === "naelao.app-tools.register") {
        // The app offers tools the chat bot may call as app.<name>. They run here, in the sandbox.
        unregisterAppTools();
        try {
          unregisterAppTools = registerAppTools(`micro-app:${appId}`, appToolMessage.tools, runInApp);
          frame.current?.contentWindow?.postMessage({ type: "naelao.app-tools.registered", ok: true }, "*");
        } catch (error) {
          unregisterAppTools = () => undefined;
          frame.current?.contentWindow?.postMessage({ type: "naelao.app-tools.registered", ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "app_tools_invalid" }, "*");
        }
        return;
      }
      if (appToolMessage?.type === "naelao.app-tool.result") {
        const resolve = typeof appToolMessage.id === "string" ? appToolCalls.current.get(appToolMessage.id) : undefined;
        if (!resolve) return;
        appToolCalls.current.delete(appToolMessage.id as string);
        try { resolve(normalizeAppToolResult({ ok: appToolMessage.ok, output: appToolMessage.output, error: appToolMessage.error })); }
        catch { resolve({ ok: false, error: "The app sent a result that could not be read." }); }
        return;
      }
      if (businessAction?.type === "naelao.extension.business-action") {
        const validId = typeof businessAction.id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(businessAction.id);
        const targetAppId = businessAction.appId;
        const allowedBusinessActionApps = businessActionApps ?? [appId];
        const validAppId = typeof targetAppId === "string" && /^[a-z][a-z0-9_-]{1,63}$/.test(targetAppId)
          && allowedBusinessActionApps.includes(targetAppId);
        const operationName = businessAction.operation;
        const actionId = businessAction.actionId;
        let size = 0;
        try { size = new TextEncoder().encode(JSON.stringify(businessAction.input ?? {})).byteLength; } catch { return; }
        const validList = operationName === "list" && actionId === undefined && businessAction.input === undefined;
        const validInvoke = operationName === "invoke" && typeof actionId === "string" && /^[a-z][a-zA-Z0-9]{0,63}$/.test(actionId)
          && businessAction.input !== null && typeof businessAction.input === "object" && !Array.isArray(businessAction.input);
        if (!validId || !validAppId || !session || (!validList && !validInvoke) || size > 64_000) return;
        if (businessActionRequests.current.has(businessAction.id as string)) return;
        if (businessActionRequests.current.size >= 4) {
          sendBusinessActionResult(businessAction.id as string, false, "business_action_concurrency_limit");
          return;
        }
        businessActionRequests.current.add(businessAction.id as string);
        const requestId = businessAction.id as string;
        const requestScope = scopeKey;
        const fetchBusinessActions = () => projectScoped
          ? callProjectExtensionBusinessAction(spaceId, projectId, targetAppId as string, session, {})
          : callSpaceSharedExtensionBusinessAction(spaceId, targetAppId as string, session, {});
        if (validInvoke) {
          if (businessActionApprovalActive.current) {
            businessActionRequests.current.delete(requestId);
            sendBusinessActionResult(requestId, false, "business_action_review_in_progress");
            return;
          }
          businessActionApprovalActive.current = true;
          void fetchBusinessActions().then(value => {
            if (scopeKeyRef.current !== requestScope) throw new Error("business_action_installation_changed");
            const review = prepareCanvasBusinessActionReview(targetAppId, actionId, businessAction.input,
              allowedBusinessActionApps, parseBusinessActionList(value));
            const pending = { ...review, requestId, scopeKey: requestScope };
            pendingBusinessActionRef.current = pending;
            setPendingBusinessAction(pending);
          }).catch(error => {
            businessActionApprovalActive.current = false;
            businessActionRequests.current.delete(requestId);
            if (scopeKeyRef.current === requestScope) sendBusinessActionResult(requestId, false,
              error instanceof Error ? error.message : "business_action_review_unavailable");
          });
          return;
        }
        void fetchBusinessActions()
          .then(value => {
            if (scopeKeyRef.current === requestScope) sendBusinessActionResult(requestId, true, parseBusinessActionList(value));
          })
          .catch(error => {
            if (scopeKeyRef.current === requestScope) sendBusinessActionResult(requestId, false,
              error instanceof Error ? error.message : "business_action_request_failed");
          })
          .finally(() => businessActionRequests.current.delete(requestId));
        return;
      }
      if (gadgetRead?.type === "naelao.extension.gadget.read") {
        if (typeof gadgetRead.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(gadgetRead.id) || !session || !projectScoped
          || !extensionInstallationId || !extensionCanvasId || typeof gadgetRead.gadgetId !== "string" || typeof gadgetRead.table !== "string"
          || !readableGadgets.some(grant => grant.gadgetId === gadgetRead.gadgetId && grant.tables.includes(gadgetRead.table as string))) return;
        const readOperation = gadgetRead.operation;
        if (!(readOperation === "list" || readOperation === "get")
          || readOperation === "get" && (typeof gadgetRead.recordId !== "string" || gadgetRead.recordId.length > 256)
          || readOperation === "list" && gadgetRead.recordId !== undefined
          || gadgetRead.limit !== undefined && (!Number.isSafeInteger(gadgetRead.limit) || Number(gadgetRead.limit) < 1 || Number(gadgetRead.limit) > 25)) return;
        void callProjectExtensionCanvasGadgetRead(spaceId, projectId, extensionInstallationId, extensionCanvasId, gadgetRead.gadgetId, session, {
          operation: readOperation, table: gadgetRead.table,
          ...(typeof gadgetRead.recordId === "string" ? { id: gadgetRead.recordId } : {}),
          ...(typeof gadgetRead.limit === "number" ? { limit: gadgetRead.limit } : {}),
        }).then(result => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: gadgetRead.id, ok: true, result }, "*"))
          .catch(error => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: gadgetRead.id, ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Gadget read failed" }, "*"));
        return;
      }
      if (operation?.type === "naelao.extension.operation") {
        if (typeof operation.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(operation.id) || !session || projectScoped
          || !["blueprint.dependencies", "blueprint.export", "blueprint.status", "marketplace.graduate", "blackboard.read", "blackboard.policy", "blackboard.sharing"].includes(String(operation.capability))
          || !capabilities.includes(String(operation.capability))) return;
        let size = 0;
        try { size = new TextEncoder().encode(JSON.stringify(operation.input ?? {})).byteLength; } catch { return; }
        if (size > (operation.capability === "blueprint.export" ? 4_500_000 : 64_000)) return;
        if (operation.capability === "blackboard.policy") {
          const input = operation.input as { projectId?: unknown; wakeEnabled?: unknown } | null;
          if (!input || typeof input.projectId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(input.projectId) || typeof input.wakeEnabled !== "boolean") return;
          if (!window.confirm(`${input.wakeEnabled ? "Enable" : "Disable"} automatic blackboard wake-ups for project ${input.projectId}?`)) {
            frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: operation.id, ok: false, error: "Cancelled" }, "*");
            return;
          }
        }
        if (operation.capability === "blackboard.sharing") {
          const input = operation.input as { projectId?: unknown; peers?: unknown; dailyLimit?: unknown } | null;
          if (!input || typeof input.projectId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(input.projectId) || !Array.isArray(input.peers) || input.peers.length > 30 || input.peers.some(p => typeof p !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(p)) || !Number.isSafeInteger(input.dailyLimit) || Number(input.dailyLimit)<0 || Number(input.dailyLimit)>50) return;
          if (!window.confirm(`Allow project ${input.projectId} to coordinate automatically with ${input.peers.join(", ") || "no projects"}, up to ${input.dailyLimit} actions per day? Automatic sharing is limited to its published summary.`)) {
            frame.current?.contentWindow?.postMessage({ type:"naelao.extension.rpc.result",id:operation.id,ok:false,error:"Cancelled" },"*"); return;
          }
        }
        const capability = operation.capability as SpaceExtensionHostCapability;
        void callSpaceSharedExtensionOperation(spaceId, session, capability, operation.input ?? {})
          .then(result => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: operation.id, ok: true, result }, "*"))
          .catch(error => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: operation.id, ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Extension operation failed" }, "*"));
        return;
      }
      if (rpc?.type === "naelao.extension.rpc") {
        const projectSettingsRequest = projectScoped && Boolean(extensionInstallationId) && rpc.path === "/api/settings";
        if (typeof rpc.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(rpc.id) || !session || projectScoped && !projectSettingsRequest
          || !["GET", "POST", "DELETE", "PATCH"].includes(String(rpc.method)) || !["/api/data", "/api/storage", "/api/settings", "/api/assistant-voice", "/api/template-setup", "/api/phone-dashboard", "/api/phone-simulate", "/mcp"].includes(String(rpc.path))
          || (rpc.path === "/mcp" && rpc.method !== "POST")
          || (rpc.path === "/api/settings" && ((rpc.method === "GET" && !capabilities.includes("extension.settings.read")) || (rpc.method === "PATCH" && (!capabilities.includes("extension.settings.read") || !capabilities.includes("extension.settings.configure"))) || !["GET", "PATCH"].includes(String(rpc.method))))
          || (rpc.path === "/api/assistant-voice" && ((rpc.method === "GET" && !capabilities.includes("assistant.voice.read")) || (rpc.method === "PATCH" && !capabilities.includes("assistant.voice.configure")) || !["GET", "PATCH"].includes(String(rpc.method))))
          || (rpc.path === "/api/template-setup" && ((rpc.method === "GET" && !capabilities.includes("template.setup.read")) || (rpc.method === "PATCH" && (!capabilities.includes("template.setup.read") || !capabilities.includes("template.setup.configure"))) || !["GET", "PATCH"].includes(String(rpc.method))))
          || (rpc.path === "/api/phone-dashboard" && (rpc.method !== "GET" || !capabilities.includes("assistant.phone.read")))
          || (rpc.path === "/api/phone-simulate" && (rpc.method !== "POST" || !capabilities.includes("assistant.phone.simulate")))
          || (rpc.query !== undefined && (!rpc.query || typeof rpc.query !== "object" || Array.isArray(rpc.query)))) return;
        const query = rpc.query as Record<string, unknown> | undefined;
        if (query && (Object.keys(query).length > 8 || Object.entries(query).some(([key, value]) => key.length > 64 || typeof value !== "string" || value.length > 256))) return;
        if (rpc.path === "/api/template-setup" && (!query || Object.keys(query).length !== 2
          || typeof query.blueprint_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(query.blueprint_id)
          || typeof query.project_id !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(query.project_id))) return;
        if (rpc.body !== undefined) {
          try { if (new TextEncoder().encode(JSON.stringify(rpc.body)).byteLength > 64_000) return; }
          catch { return; }
        }
        const result = projectSettingsRequest
          ? callProjectExtensionSettings(spaceId, projectId, extensionInstallationId!, session, { method: rpc.method as "GET" | "PATCH", ...(rpc.body !== undefined ? { body: rpc.body } : {}) })
          : callSpaceSharedExtensionApi(spaceId, appId, session, { method: rpc.method as "GET" | "POST" | "DELETE" | "PATCH", path: rpc.path as "/api/data" | "/api/storage" | "/api/settings" | "/api/assistant-voice" | "/api/template-setup" | "/api/phone-dashboard" | "/api/phone-simulate" | "/mcp", ...(query ? { query: query as Record<string, string> } : {}), ...(rpc.body !== undefined ? { body: rpc.body } : {}) });
        void result
          .then(result => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: rpc.id, ok: true, result }, "*"))
          .catch(error => frame.current?.contentWindow?.postMessage({ type: "naelao.extension.rpc.result", id: rpc.id, ok: false, error: error instanceof Error ? error.message.slice(0, 300) : "Extension API request failed" }, "*"));
        return;
      }
      try {
        const message = parseCanvasMessage(event.data, projectId);
        if (message.type === "canvas.action") onAction(message.action, message.payload, message.requestId);
        return;
      } catch { /* compatibility envelope below remains data-only and project-bound */ }
      const data = event.data as { type?: unknown; projectId?: unknown; action?: unknown; payload?: unknown };
      if (data?.type !== "mcp.ui_action" || data.projectId !== projectId || typeof data.action !== "string" || !/^[a-z][a-z0-9_.:-]{0,127}$/i.test(data.action) || !data.payload || typeof data.payload !== "object" || Array.isArray(data.payload)) return;
      const entries = Object.entries(data.payload as Record<string, unknown>);
      if (entries.length > 128 || entries.some(([key, item]) => key.length > 128 || (item !== null && !["string", "number", "boolean"].includes(typeof item)) || (typeof item === "string" && item.length > 16_384) || (typeof item === "number" && !Number.isFinite(item)))) return;
      onAction(data.action, data.payload as Record<string, unknown>);
    };
    window.addEventListener("message", receive);
    const relay = (event: Event) => {
      try {
        const message = parseCanvasMessage((event as CustomEvent).detail, projectId);
        if (message.type === "canvas.state") frame.current?.contentWindow?.postMessage(message, "*");
        return;
      } catch { /* Only bounded, project-scoped canvas.state crosses into the opaque iframe. */ }
      const result = (event as CustomEvent).detail as { type?: unknown; action?: unknown; request_id?: unknown; error?: unknown; run_id?: unknown };
      if (result && typeof result === "object" && typeof result.type === "string" && result.type.startsWith("mcp.ui_action.")
        && typeof result.request_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(result.request_id)) {
        const status = result.type === "mcp.ui_action.queued" ? "queued" : result.type === "mcp.ui_action.completed" ? "completed"
          : result.type === "mcp.ui_action.accepted" ? "accepted" : "failed";
        frame.current?.contentWindow?.postMessage({ type: "naelao.extension.action.result", id: result.request_id,
          result: { status, ...(typeof result.error === "string" ? { error: result.error } : {}), ...(typeof result.run_id === "string" ? { run_id: result.run_id } : {}) } }, "*");
      }
    };
    window.addEventListener("naelao:mcp-ui-result", relay);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("naelao:mcp-ui-result", relay);
      unregisterAppTools();
      for (const resolve of pendingAppToolCalls.values()) resolve({ ok: false, error: "The app was closed before it answered." });
      pendingAppToolCalls.clear();
    };
  }, [onAction, projectId, projectScoped, extensionInstallationId, extensionCanvasId, readableGadgets, businessActionApps, session, spaceId, appId, capabilities, scopeKey, sendBusinessActionResult]);

  async function confirmBusinessAction() {
    const review = pendingBusinessActionRef.current;
    if (!review || confirmingBusinessActionRef.current) return;
    if (review.scopeKey !== scopeKeyRef.current || !session || !(businessActionApps ?? [appId]).includes(review.appId)) {
      cancelBusinessAction("business_action_installation_changed");
      return;
    }
    confirmingBusinessActionRef.current = true;
    setConfirmingBusinessAction(true);
    let keepPendingForRetry = false;
    try {
      const response = projectScoped
        ? await callProjectExtensionBusinessAction(spaceId, projectId, review.appId, session, { actionId: review.action.id, input: review.input })
        : await callSpaceSharedExtensionBusinessAction(spaceId, review.appId, session, { actionId: review.action.id, input: review.input });
      if (review.scopeKey === scopeKeyRef.current) sendBusinessActionResult(review.requestId, true, response);
    } catch (error) {
      if (review.action.effects === "transactional_write" && isUncertainBusinessActionFailure(error)) {
        keepPendingForRetry = true;
        setUncertainBusinessAction(true);
        return;
      }
      if (review.scopeKey === scopeKeyRef.current) sendBusinessActionResult(review.requestId, false,
        error instanceof Error ? error.message : "business_action_request_failed");
    } finally {
      confirmingBusinessActionRef.current = false;
      setConfirmingBusinessAction(false);
      if (!keepPendingForRetry && pendingBusinessActionRef.current === review) {
        pendingBusinessActionRef.current = null;
        businessActionApprovalActive.current = false;
        businessActionRequests.current.delete(review.requestId);
        setPendingBusinessAction(null);
        setUncertainBusinessAction(false);
      }
    }
  }

  function cancelBusinessAction(reason = "business_action_cancelled") {
    const review = pendingBusinessActionRef.current;
    if (!review) return;
    pendingBusinessActionRef.current = null;
    businessActionApprovalActive.current = false;
    businessActionRequests.current.delete(review.requestId);
    const wasUncertain = uncertainBusinessAction;
    setUncertainBusinessAction(false);
    setPendingBusinessAction(null);
    if (review.scopeKey === scopeKeyRef.current) sendBusinessActionResult(review.requestId, false,
      wasUncertain ? "business_action_outcome_uncertain" : reason);
  }

  React.useEffect(() => {
    if (pendingBusinessAction) cancelBusinessActionButton.current?.focus();
  }, [pendingBusinessAction]);

  React.useEffect(() => {
    setPendingBusinessAction(null);
    setUncertainBusinessAction(false);
    return () => {
      const pending = pendingBusinessActionRef.current;
      if (pending) sendBusinessActionResult(pending.requestId, false, "business_action_installation_changed");
      pendingBusinessActionRef.current = null;
      businessActionApprovalActive.current = false;
      businessActionRequests.current.clear();
    };
  }, [scopeKey, sendBusinessActionResult]);

  return <>
    {pendingBusinessAction && <section aria-labelledby="canvas-business-action-title" aria-label="Extension business action review"
      style={{ border: "2px solid var(--border, #888)", borderRadius: 8, padding: 16, margin: "12px 0" }}>
      <h2 id="canvas-business-action-title">Review extension action</h2>
      <p><strong>{pendingBusinessAction.action.name}</strong> · {pendingBusinessAction.appId}</p>
      <p>{pendingBusinessAction.action.description}</p>
      {uncertainBusinessAction
        ? <p role="alert">The response was not received. The action may have completed. Retrying sends the same reviewed values and idempotency key.</p>
        : <p>{pendingBusinessAction.action.effects === "read_only" ? "This reads data." : "This changes business data."} Confirm the exact request before it runs.</p>}
      <pre style={{ overflowX: "auto", whiteSpace: "pre-wrap" }}>{JSON.stringify(pendingBusinessAction.input, null, 2)}</pre>
      {uncertainBusinessAction && <Button variant="secondary" disabled={confirmingBusinessAction || pendingBusinessAction.scopeKey !== scopeKey}
        onClick={() => cancelBusinessAction("business_action_outcome_uncertain")}>Dismiss without retrying</Button>}{" "}
      {!uncertainBusinessAction && <Button ref={cancelBusinessActionButton} variant="secondary" disabled={confirmingBusinessAction || pendingBusinessAction.scopeKey !== scopeKey}
        onClick={() => cancelBusinessAction()}>Cancel</Button>}{" "}
      <Button disabled={confirmingBusinessAction || pendingBusinessAction.scopeKey !== scopeKey} onClick={() => void confirmBusinessAction()}>
        {confirmingBusinessAction ? "Running…" : uncertainBusinessAction ? "Retry same request" : "Confirm and run"}
      </Button>
    </section>}
    <iframe ref={frame} data-testid="micro-app-canvas" title="Micro-app" src={src} sandbox="allow-forms allow-modals allow-popups allow-scripts" className="micro-app-frame" />
  </>;
}
