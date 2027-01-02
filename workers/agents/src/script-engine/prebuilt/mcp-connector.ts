/**
 * mcp-connector (spec §12 / CLAUDE.md CURRENT DIRECTION #8 / A1 appendix "MCP as scripts").
 *
 * This is THE bridge that turns the script-native agent's 6-op surface into reach over any
 * external platform (Whop, Gumroad, Beehiiv, Cal.com, Etsy, …). MCP is NOT a hardcoded
 * integration — it is this one prebuilt script, exposing four operations the agent calls via
 * script.run:
 *
 *   mcp.register(name, url, auth_type?, credential_name?)  → register an MCP server for the space
 *   mcp.list_servers()                                     → list registered servers
 *   mcp.list_tools(server, search?)                        → discover a server's tools
 *   mcp.call(server, tool, params)                         → invoke a tool
 *
 * Connectors are reached through the existing `naelao-mcp-hub` worker, which owns the registry,
 * SSRF guards, and credential resolution (the agent never sees the secret). A "Whop connector"
 * is therefore just an MCP server registration + the distilled scripts that wrap its tools —
 * exactly the script-native, not-hardcoded model. A server is addressed by its human name; the
 * connector resolves the name → id against the hub so distilled scripts stay readable.
 *
 * Connected providers own their commerce and accounting operations. Naelao does not custody or
 * ledger a user's external sales; connector operations remain subject to scope and approval policy.
 */

import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { getConnector } from "../../connectors/catalogue.js";
import { botAppDecision, botAppRefusal, connectorActionKind, isAppOfferedToBot } from "../../connectors/bot-app-grants.js";
import { mintInternalToken, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { rankToolsByMeaning } from "../tool-ranking.js";
import { shortAnswers } from "./mcp-short-answer.js";
import { isReadOnlyAppCall } from "../app-reads.js";
import { appTool, showListing, SHOW_ALL_UP_TO, type AppTool } from "./mcp-tool-listing.js";
import { traced } from "@naelao/tracing";
import { connectedDraftApprovalText, connectedDraftContent, connectedDraftSend } from "../connected-drafts.js";

interface HubServer {
  id: string;
  name: string;
  url: string;
  auth_type?: string;
  enabled?: boolean | number;
  /** False when it is another person's account, or this run is not in private. */
  usable?: boolean;
  /** The app, when this is a further account of it under another name. */
  app?: string | null;
  /** What its owner calls the account. */
  label?: string | null;
}
interface HubAlias { alias: string; server_id: string }

function hub(ctx: PrebuiltOpContext): Fetcher {
  const f = ctx.env.mcpHubWorker;
  if (!f) throw new Error("mcp-connector: MCP hub (MCP_HUB) is not configured");
  return f;
}

/** Common headers for hub calls — tenant scopes the registry; agent id is for credential audit.
 *  §A1.17 Phase I: mcp-hub now gates its routes with requireInternalHmac (defense-in-depth on
 *  top of workers_dev=false, matching every other internal-only worker) — mints a real,
 *  60s-scoped token rather than trusting a static identity header.
 *
 *  §A1.18 connector scope model: `x-naelao-user-id` now carries the REAL acting end user
 *  (`ctx.env.userId` — the person this run is on behalf of, absent for a space-level/system run),
 *  not the agent id — this is what lets mcp-hub's buildAuthHeaders resolve a `scope='user'`
 *  connector credential (a member's own personal account) instead of only ever the space-shared
 *  one. `x-naelao-agent-id` (unchanged) stays the agent id, for the credential vault's own audit
 *  trail — the two were previously conflated onto one header, which is exactly why a user-scoped
 *  credential could never be resolved before this change.
 *
 *  Exported so other prebuilts (e.g. revenue-tracker) can call an already-registered MCP server's
 *  tool without re-implementing the hub request-shaping/credential-resolution logic.
 *
 *  §A1 connector default-vs-personal switch: `connectorRef`, when given, is looked up in
 *  `ctx.env.connectorAccountMode` (a per-session preference NaelaoAgentDO reads once at run start
 *  — see its own doc) and forwarded as `x-naelao-connector-scope`, which mcp-hub's buildAuthHeaders
 *  uses to prefer the business-shared credential (default) or REQUIRE the caller's own personal
 *  one instead of silently falling back. Absent connectorRef or an unset preference sends nothing,
 *  which resolves exactly as before this feature existed. */
export async function hubHeaders(ctx: PrebuiltOpContext, connectorRef?: string): Promise<Record<string, string>> {
  // In a group chat the shared business account is the only choice, even if the asker switched
  // this connector to their personal account in their own chat.
  const mode = ctx.env.sharedChat ? "business" : connectorRef ? ctx.env.connectorAccountMode?.[connectorRef.toLowerCase()] : undefined;
  return {
    "content-type": "application/json",
    "x-naelao-tenant-id": ctx.env.tenantId,
    ...(ctx.env.userId ? { "x-naelao-user-id": ctx.env.userId } : {}),
    "x-naelao-agent-id": ctx.env.agentId,
    ...(ctx.env.projectId ? { "x-naelao-project-id": ctx.env.projectId } : {}),
    ...(ctx.env.runId ? { "x-naelao-run-id": ctx.env.runId } : {}),
    ...(mode ? { "x-naelao-connector-scope": mode } : {}),
    ...(ctx.env.privateConnectionUser ? { "x-naelao-private-user": ctx.env.privateConnectionUser } : {}),
    "x-naelao-internal-token": await mintInternalToken(ctx.env.platformSecret ?? "", ctx.env.tenantId),
  };
}

/** Analytics "Actions a rule blocked": one row per refusal by a per-bot app permission. Best-effort
 *  and bounded — counting must never change the refusal the model sees. */
async function reportBlockedAction(ctx: PrebuiltOpContext, refusal: Error, appKey: string, tool: string): Promise<Error> {
  const spaces = ctx.env.spacesWorker;
  if (!spaces || !ctx.env.tenantId || !ctx.env.spaceId) return refusal;
  try {
    await traced(spaces).fetch(await signInternalRequest(new Request(`http://spaces-worker/internal/spaces/${encodeURIComponent(ctx.env.spaceId)}/agent-activity`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": ctx.env.tenantId,
        "x-naelao-internal-token": await mintInternalToken(ctx.env.platformSecret ?? "", ctx.env.tenantId),
      },
      body: JSON.stringify({
        space_id: ctx.env.spaceId,
        project_id: ctx.env.projectId ?? null,
        agent_id: ctx.env.agentId,
        event_type: "action_blocked",
        summary: `${appKey}.${tool}: ${String((refusal as unknown as Record<string, unknown>)["appGrant"] ?? "blocked")}`.slice(0, 200),
      }),
    }), ctx.env.platformSecret ?? ""));
  } catch { /* observability only */ }
  return refusal;
}

export async function hubFetch(
  ctx: PrebuiltOpContext,
  path: string,
  init: { method: string; body?: unknown },
  connectorRef?: string,
  extraHeaders?: Record<string, string>
): Promise<unknown> {
  const resp = await traced(hub(ctx)).fetch(
    await upgradeInternalRequest(new Request(`http://mcp-hub/v1/spaces/${ctx.env.spaceId}${path}`, {
      method: init.method,
      headers: { ...(await hubHeaders(ctx, connectorRef)), ...extraHeaders },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }), ctx.env.platformSecret)
  );
  const json = await resp.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  if (!resp.ok) {
    const msg = (json["message"] as string) ?? `mcp-hub ${path} failed: ${resp.status}`;
    throw new Error(msg);
  }
  return json;
}

/** A shell loop resolves the same app before every call, three lists each time. They are kept for a few seconds
 *  of one run; the hub still checks every call itself. */
const LIST_KEPT_MS = 15_000;
const kept = new WeakMap<object, Map<string, { at: number; answer: Promise<unknown> }>>();

export function hubList(ctx: PrebuiltOpContext, path: "/connector-aliases" | "/mcp-servers"): Promise<unknown> {
  const lists = kept.get(ctx.env) ?? new Map<string, { at: number; answer: Promise<unknown> }>();
  kept.set(ctx.env, lists);
  const found = lists.get(path);
  if (found && Date.now() - found.at < LIST_KEPT_MS) return found.answer;
  const answer = hubFetch(ctx, path, { method: "GET" });
  lists.set(path, { at: Date.now(), answer });
  answer.catch(() => lists.delete(path));
  return answer;
}

/**
 * Resolve a server reference (name OR id) to its registry id.
 *
 * Growth-layer "click Install" onboarding: when the reference matches a KNOWN catalogue
 * connector (e.g. an agent tries `mcp.call({server:"twitter", ...})` before the business has
 * connected Twitter) the error carries `needs_connector`/`connector_id`/`connector_name` fields
 * (same pattern as structured connector errors) so the
 * reasoning loop's own answer can tell the human exactly which app to connect, by name, instead
 * of a bare "server not found." A ref that matches NO catalogue entry at all (a typo, or a
 * template the agent invented) gets the old plain error — there's nothing to prompt-install.
 */
export async function resolveServerId(ctx: PrebuiltOpContext, ref: string): Promise<string> {
  return (await resolveServer(ctx, ref)).id;
}

/** Resolve a server reference (alias, id or name) to its registry id and connection name. The
 *  name is the key per-bot app permissions are stored under. */
export async function resolveServer(ctx: PrebuiltOpContext, ref: string): Promise<{ id: string; name: string; app?: string }> {
  const aliasList = (await hubList(ctx, "/connector-aliases")) as { data?: HubAlias[] };
  const alias = aliasList.data?.find((entry) => entry.alias === ref);
  const listed = (await hubList(ctx, "/mcp-servers")) as { data?: HubServer[] };
  const servers = listed.data ?? [];
  if (alias) return { id: alias.server_id, name: servers.find((s) => s.id === alias.server_id)?.name ?? alias.server_id };
  const match = servers.find((s) => s.id === ref) ?? servers.find((s) => s.name === ref);
  if (match) return { id: match.id, name: match.name, ...(match.app ? { app: match.app } : {}) };

  const catalogued = getConnector(ref);
  if (catalogued) {
    const err = new Error(
      catalogued.status === "available"
        ? `'${catalogued.name}' is not connected yet for this business. Ask the business owner/admin ` +
          `to connect it from the Connectors panel (Business detail → Connect Apps), then try again.`
        : `'${catalogued.name}' is coming soon and cannot be connected yet.`
    );
    const meta = err as unknown as Record<string, unknown>;
    meta["needsConnector"] = catalogued.status === "available";
    meta["connectorId"] = catalogued.id;
    meta["connectorName"] = catalogued.name;
    meta["connectorStatus"] = catalogued.status;
    throw err;
  }
  throw new Error(`mcp-connector: no registered server named '${ref}'`);
}

/** Says which apps have more than one account here, so the bot asks instead of picking. */
function accountChoices(servers: ReadonlyArray<{ name: string; app?: string | null; label?: string | null }>): string {
  const byApp = new Map<string, string[]>();
  for (const server of servers) byApp.set(server.app ?? server.name, [...byApp.get(server.app ?? server.name) ?? [],
    server.label ? `${server.name} ("${server.label}")` : server.name]);
  return [...byApp].filter(([, names]) => names.length > 1)
    .map(([app, names]) => `Several ${app} accounts are connected: ${names.join(", ")}. Ask the person which one to use unless they have already said; never pick for them.`)
    .join(" ");
}

async function resolveConnectorAlias(ctx: PrebuiltOpContext, ref: string): Promise<HubAlias | null> {
  const listed = (await hubList(ctx, "/connector-aliases")) as { data?: HubAlias[] };
  return listed.data?.find((entry) => entry.alias === ref) ?? null;
}

/** One `mcp.call` may repeat a lookup this often. A shell loop over 100 searches ran past the command's time,
 *  so the bot split it into chunks and paid for a model call and an approval on each. */
const MANY_LOOKUPS = 100;
/** Few enough at once to stay inside an app's rate limit (Gmail allows one person about 50 searches a second). */
const AT_ONCE = 4;
const RETRY_AFTER_MS = 2_000;
const RATE_LIMITED = /\b429\b|rate.?limit|too many requests|quota/i;

async function lookUpEach(list: Record<string, unknown>[], send: (params: Record<string, unknown>) => Promise<unknown>, full: boolean) {
  // A lookup is safe to send again, so one turned away for going too fast waits and tries once more.
  const one = async (params: Record<string, unknown>) => {
    try {
      return await send(params);
    } catch (error) {
      if (!RATE_LIMITED.test(String((error as Error).message))) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
      return await send(params);
    }
  };
  const results: Array<{ ok: true; result: unknown } | { ok: false; error: string }> = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
    while (next < list.length) {
      const index = next++;
      try {
        const answer = await one(list[index]!) as { result?: unknown };
        results[index] = { ok: true, result: answer?.result ?? answer };
      } catch (error) {
        results[index] = { ok: false, error: String((error as Error).message).slice(0, 200) };
      }
    }
  }));
  const failures = results.flatMap((entry, index) => entry.ok ? [] : [{ index, error: entry.error }]);
  // The counts come first, so they are still there when a long answer is cut.
  const cut = full ? undefined : shortAnswers(results.map((entry) => entry.ok ? entry.result : undefined));
  return { total: list.length, succeeded: list.length - failures.length, failed: failures.length, failures: failures.slice(0, 5),
    ...(cut?.shortened ? { shortened: cut.shortened } : {}),
    results: cut?.shortened ? results.map((entry, index) => entry.ok ? { ok: true as const, result: cut.answers[index] } : entry) : results };
}

const NEEDS_SHARING_NOTE = "These apps are connected but private to a person, so they cannot be used in this chat or run. " +
  "Tell the person the app needs to be shared: whoever connected it opens Apps and chooses Share.";

export const mcpConnector: PrebuiltScript = {
  name: "mcp-connector",
  description:
    "Connect to and use external platforms over MCP (Whop, Gumroad, Beehiiv, Cal.com, etc.). " +
    "register a server, list its tools, and call them within the connected account's scope. " +
    "When the person asks about their own email, calendar or documents (Gmail, Drive and so on), call mcp.list_servers " +
    "first and use the connected app.",
  manual_markdown: `# Connected app routing

Use a connected app's declared MCP tools when they cover the requested operation; they are the preferred supported path because the app author defines the available operations. Browser automation is the fallback for steps that the connector does not expose.

Before acting, confirm the connection's scope and use only the account available to this Space, project, or user. Do not switch to a broader account just because a narrower connection is missing. If the app is not connected, surface the exact app and scope needed so the user can connect it once.

Verify the result after an external write. If a request times out or returns an uncertain result, check the provider state before retrying. Never repeat a send, purchase, refund, deletion, or submission just to see whether it worked.`,
  domain: "comms",
  requires_tier: 2,
  inputSchemas: {
    "mcp.list_tools": { type: "object", required: ["server"], additionalProperties: false, properties: { server: { type: "string" }, search: { type: "string", description: "Keywords for what you want to do: the action and the thing, each with a few synonyms (for example \"add create new lead contact prospect\"), because apps name things differently. An app with more than 30 tools then returns the best 10 matches in full and only the names of the rest; search an exact name to see that tool." } } },
    "mcp.call": { type: "object", required: ["server", "tool"], additionalProperties: false, properties: {
      server: { type: "string" }, tool: { type: "string" }, params: { type: "object", additionalProperties: true },
      params_list: { type: "array", maxItems: MANY_LOOKUPS, items: { type: "object", additionalProperties: true }, description: "Lookups only: run the tool once for each entry, instead of params." },
      full: { type: "boolean", description: "A repeated lookup answers short; true gives the whole answer." },
    } },
  },
  operations: {
    // mcp.register — add an MCP server for this space. credential_name (optional) references a
    // vault credential (space_credentials) the hub resolves at call time; the agent never holds it.
    async register(args, ctx) {
      const name = String(args["name"] ?? "").trim();
      const url = String(args["url"] ?? "").trim();
      if (!name || !url) throw new Error("mcp.register requires { name, url }");

      const authType = (args["auth_type"] as string) ?? "none";
      const credentialName = args["credential_name"] as string | undefined;
      const result = (await hubFetch(ctx, "/mcp-servers", {
        method: "POST",
        body: {
          name,
          url,
          auth_type: authType,
          ...(credentialName ? { auth_secret_name: credentialName } : {}),
        },
      })) as HubServer;
      kept.delete(ctx.env);
      return { id: result.id, name: result.name, url: result.url, auth_type: result.auth_type };
    },

    async list_servers(_args, ctx) {
      const listed = (await hubFetch(ctx, "/mcp-servers", { method: "GET" })) as { data?: HubServer[] };
      // Per-bot app permissions: an app this bot has no access to is not offered at all.
      const offered = (listed.data ?? []).filter((server) => isAppOfferedToBot(ctx.env, server.name));
      // Named, so the bot can say why it is not using a connected app instead of "not connected".
      const needsShare = offered.filter((server) => server.usable === false).map((server) => server.name);
      const servers = offered.filter((server) => server.usable !== false);
      const several = accountChoices(servers);
      const note = [needsShare.length ? NEEDS_SHARING_NOTE : "", several].filter(Boolean).join(" ");
      return { servers, ...(needsShare.length ? { needs_sharing: needsShare } : {}), ...(note ? { note } : {}) };
    },

    async list_tools(args, ctx) {
      const ref = String(args["server"] ?? "").trim();
      if (!ref) throw new Error("mcp.list_tools requires { server }");
      const server = await resolveServer(ctx, ref);
      if (!isAppOfferedToBot(ctx.env, server.name)) throw await reportBlockedAction(ctx, botAppRefusal(server.name, "deny", "list_tools", false), server.name, "list_tools");
      // D11.8.14: a large app answers a search with its best matches instead of every schema.
      const search = typeof args["search"] === "string" ? args["search"].trim() : "";
      const path = `/mcp-servers/${server.id}/tools`;
      const embed = ctx.env.embedTexts;
      if (search && embed) {
        const full = (await hubFetch(ctx, path, { method: "GET" })) as { tools?: unknown[] };
        const tools = (full.tools ?? []).map(appTool).filter((tool): tool is AppTool => !!tool);
        // A server's small list is shown whole, as the hub does; a provider's is too long to, however few its actions.
        if (tools.length <= SHOW_ALL_UP_TO && !tools.some((tool) => tool.source["slug"] !== undefined)) return full;
        try {
          const best = await rankToolsByMeaning<AppTool>(tools, search, embed);
          return showListing(full, search, [...best.tools, ...best.other_names.map((name) => tools.find((tool) => tool.name === name)!)]);
        } catch { /* word matching still answers */ }
      }
      return showListing(await hubFetch(ctx, `${path}${search ? `?q=${encodeURIComponent(search)}` : ""}`, { method: "GET" }), search);
    },

    async call(args, ctx) {
      const ref = String(args["server"] ?? "").trim();
      const tool = String(args["tool"] ?? "").trim();
      if (!ref || !tool) throw new Error("mcp.call requires { server, tool }");

      const alias = await resolveConnectorAlias(ctx, ref);
      const server = await resolveServer(ctx, ref);
      // Per-bot app permissions (Connected apps → Who can touch what). The hub re-checks live;
      // refusing here gives the model the reason without a provider round trip.
      const visible = isAppOfferedToBot(ctx.env, server.name);
      // Catalogue apps state each tool's kind. A Composio tool is a read only by the app's own marking.
      let kind = connectorActionKind(server.app ?? server.name, tool);
      if (kind === "write" && botAppDecision(ctx.env, server.name, tool) !== "allow" && await isReadOnlyAppCall(ctx.env, args)) kind = "read";
      const decision = botAppDecision(ctx.env, server.name, tool, kind);
      if (!visible || decision === "deny") throw await reportBlockedAction(ctx, botAppRefusal(server.name, decision, tool, visible), server.name, tool);
      // asks_first: only a call the loop's approval flow approved (exact input, one use) may say so.
      const approved = decision === "approval"
        ? ctx.env.consumeAppGrantApproval?.("mcp.call", args) === true
        : false;
      if (decision === "approval" && !approved) throw await reportBlockedAction(ctx, botAppRefusal(server.name, decision, tool, true), server.name, tool);
      const path = alias
        ? `/connector-aliases/${encodeURIComponent(alias.alias)}/tools/call`
        : `/mcp-servers/${server.id}/tools/call`;
      const send = (input: Record<string, unknown>) => hubFetch(ctx, path, {
        method: "POST",
        body: { tool_name: tool, input },
      }, ref, {
        "x-naelao-connector-action-kind": kind,
        ...(approved ? { "x-naelao-app-grant-approved": "1" } : {}),
      });
      const many = args["params_list"];
      if (many === undefined) {
        const draftSend = connectedDraftSend(args);
        if (draftSend) {
          const approvedDraft = ctx.env.consumeConnectedDraftApproval?.(args);
          if (!approvedDraft) throw new Error("This saved draft send has no matching one-use recipient and body approval.");
          const current = connectedDraftContent(await hubFetch(ctx, path, {
            method: "POST", body: { tool_name: "GMAIL_GET_DRAFT", input: { draft_id: draftSend.draftId } },
          }, ref, { "x-naelao-connector-action-kind": "read" }));
          if (!current || JSON.stringify(connectedDraftApprovalText(current)) !== JSON.stringify(connectedDraftApprovalText(approvedDraft)))
            throw new Error("The connected Gmail draft changed or could not be verified after approval; the send was refused.");
        }
        return await send((args["params"] as Record<string, unknown>) ?? (args["arguments"] as Record<string, unknown>) ?? {});
      }
      if (!Array.isArray(many) || !many.length || many.length > MANY_LOOKUPS) throw new Error(`params_list takes 1 to ${MANY_LOOKUPS} entries`);
      // One approval must never cover many changes.
      if (decision === "approval" || (kind !== "read" && !await isReadOnlyAppCall(ctx.env, { server: ref, tool }))) throw new Error(`params_list is for lookups only; call '${tool}' once with params`);
      return await lookUpEach(many as Record<string, unknown>[], send, args["full"] === true);
    },
  },
};
