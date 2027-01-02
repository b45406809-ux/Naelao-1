/** Lets a bot build an extension for its own Project. It can only save a draft: a person sees what it will be able to
 * access and adds it. The host checks and signs it then. */
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import type { PrebuiltScript } from "./index.js";

const FORMAT = `manifest (object), artifacts (object: "./file" -> text). manifest = {id:"ext_x", type:"extension", declaredPermissions:[], ` +
  `capabilityRequirements:[exactly what parts need], gadgets:[], daemons:[], commands:[], bundle:{schemaVersion:"1.0", kind:"extension_bundle", ` +
  `id:"ext_x", version:"1.0.0", primitives:[...], workerRoles:[...]}}. Every primitive has schemaVersion:"1.0", version, permissions:[], ` +
  `capabilityRequirements:[], lifecycle:{}. gadget:{scope:"PROJECT_BOUND", schemaSql}. canvas:{layout:"CanvasMount", component:"./screen.html", ` +
  `dynamicPage:false, gadgetReads:[{gadgetId,tables}], gadgetWrites:[{gadgetId,tables,operations}]}, with capabilityRequirements ` +
  `extension.gadget.read / extension.gadget.write on it. workflow:{executionMode:"interactive", entry:"./job.ts" (export async function execute(step, ctx)), ` +
  `steps:[], toolNames:[...], schedule? (UTC cron, at most every 15 min)}. A workflow that reads or writes tables also needs workerRoles ` +
  `[{id, principal:"project_member", invocation:"workflow_step", execution:"worker", entry, primitiveIds:[workflowId], gadgetActions:[{gadgetId,operations,tables}]}]. ` +
  `To read the person's apps: bundle.apps [{id, app:"gmail"|"googlecalendar"|..., actions:[read-only action names from mcp.list_tools], purpose, required}], "extension.app.call" in the workflow toolNames, ` +
  `ctx.apps.call(stepKey, id, action, params), and the capability extension.apps.read. Nothing can send or change. ` +
  `Capabilities: extension.project_canvas, extension.gadget.read, extension.gadget.write, extension.workflow, extension.workflow.schedule. ` +
  `A screen asks the app with parent.postMessage({type:"naelao.extension.gadget.read"|"naelao.extension.gadget.write", id, gadgetId, table, operation, record?, recordId?}, "*") ` +
  `and hears "naelao.extension.rpc.result" {id, ok, result, error}; rows are in result.result.structuredContent.`;

export const extensionDraft: PrebuiltScript = {
  name: "extension-draft",
  description: "Build an app for this Project (screens, tables, workflows) for the person to review and add.",
  domain: "orchestration",
  requires_tier: 1,
  paramHints: { "extension.draft": FORMAT },
  operations: {
    async "extension.draft"(args, ctx) {
      const { spacesWorker, platformSecret = "", tenantId, spaceId, projectId, userId } = ctx.env;
      if (!spacesWorker || !projectId) throw new Error("extension_draft_needs_a_project");
      const parsed = (value: unknown) => typeof value === "string" ? JSON.parse(value) as unknown : value;
      const response = await traced(spacesWorker).fetch(await signInternalRequest(new Request(
        `http://spaces-worker/internal/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/extension-drafts`,
        { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
          "x-naelao-internal-token": await mintInternalToken(platformSecret, tenantId), ...(userId ? { "x-naelao-user-id": userId } : {}) },
          body: JSON.stringify({ manifest: parsed(args["manifest"]), artifacts: parsed(args["artifacts"]) }) }), platformSecret));
      const body = await readBoundedResponseJson<Record<string, unknown>>(response, 64 * 1024).catch(() => ({} as Record<string, unknown>));
      if (!response.ok) return { ok: false, error: `${String(body["error_code"] ?? response.status)}${body["hint"] ? `: ${String(body["hint"])}` : ""}` };
      return { ...body, next: "Nothing is installed yet. Tell the person to open Discover, then this bot's add-ons, check what it can access and tap Add." };
    },
  },
};
