/**
 * workspace-admin (§A1.17 Phase G) — lets an agent (specifically the Launchpad business-builder
 * Space Assistant) actually SCAFFOLD a business: create/list/configure owner-controlled bots and
 * read the Space's agent roster. Tier 2 (pure orchestration over the
 * already-existing spaces-worker project routes — no new backend mechanism, per the "reuse, don't
 * reinvent" principle).
 *
 * `project.create_from_template` mirrors the exact 4-step sequence the agents worker's own
 * `POST /spaces/:spaceId/projects/from-template` route already performs (create → configure →
 * seed rules → seed scheduled jobs) rather than calling that route over HTTP — this prebuilt runs
 * inside the SAME Worker as that route (both in workers/agents), and a Durable Object has no
 * "call my own Worker's HTTP router" primitive, so the sequence is replicated against the spaces
 * worker binding directly, using the identical project-templates catalogue.
 * `project.create` is the ad-hoc counterpart: a plain named bot for something the catalogue
 * has no template for, which is what a person clicking "New project" in the shell gets.
 *
 * ACTING USER (§A1.18 follow-up — this fixes a real bug, not just attribution). Every call below
 * forwards `x-naelao-user-id` when the run has an acting user. Without it the spaces worker
 * computes `created_by: undefined, system_caller: true`; an ownerless bot is invalid under the
 * single-owner model, so create is refused unless there is an acting Space member. Forwarding
 * that identity makes the caller the bot's canonical owner and preserves user-level audit.
 *
 * All mutating ops (`project.create`, `project.create_from_template`, `project.configure`) are
 * gate-worthy action names — under the default guided policy the owner reviews structural changes
 * before they happen. Read-only ops (`project.list`, `agent.list`) are never gated. Archiving a bot is
 * `project.configure` with `status: 'archived'` rather than its own op — the PATCH is a
 * passthrough, so name/description/caps/agent-bindings/status all go through one place.
 */

import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { mintInternalToken, readBoundedResponseJson, readBoundedResponseText, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

async function spacesCall(ctx: PrebuiltOpContext, method: string, path: string, body?: Record<string, unknown>): Promise<unknown> {
  if (!ctx.env.spacesWorker) throw new Error("workspace-admin unavailable: spaces worker binding not configured");
  const token = await mintInternalToken(ctx.env.platformSecret ?? "", ctx.env.tenantId);
  const resp = await traced(ctx.env.spacesWorker).fetch(
    await signInternalRequest(new Request(`http://spaces-worker${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": ctx.env.tenantId,
        "x-naelao-internal-token": token,
        // Act ON BEHALF OF the person who asked, whenever there is one. This is load-bearing, not
        // cosmetic — see the header note above. Omitted (byte-identical to the prior behavior) for
        // a genuinely system-initiated run: a cron tick, a channel drain, or provision-time
        // scaffolding, none of which have an acting user.
        ...(ctx.env.userId ? { "x-naelao-user-id": ctx.env.userId } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), ctx.env.platformSecret ?? "")
  );
  if (!resp.ok) throw new Error(`workspace-admin ${method} ${path} failed: ${resp.status} ${(await readBoundedResponseText(resp, 8 * 1024).catch(() => "")).slice(0, 300)}`);
  return readBoundedResponseJson(resp, 2 * 1024 * 1024);
}

export const workspaceAdmin: PrebuiltScript = {
  name: "workspace-admin",
  description:
    "Scaffold and manage a Space workspace: create owner-controlled bots, " +
    "schedule bot work, list and reconfigure bots (including renaming and archiving them), " +
    "and read the Space's installed assistant roster. " +
    "Creating or reconfiguring a bot is a structural change to the Space — a Space manager " +
    "reviews it before it happens.",
  domain: "api",
  requires_tier: 2,
  operations: {
    // The ad-hoc counterpart to create_from_template: what "New project" in the shell does. Use
    // this whenever the person asks for a project the template catalogue has no entry for.
    "project.create": async (a, c) => {
      const name = String(a["name"] ?? "").trim();
      if (!name) throw new Error("project.create requires name");
      if (!c.env.userId) throw new Error("A person must own each new bot. Ask an active Space member to create it.");
      if (a["visibility"] !== undefined) throw new Error("Bot visibility is owner-only and can no longer be configured.");
      return spacesCall(c, "POST", `/spaces/${c.env.spaceId}/projects`, {
        name,
        ...(a["description"] ? { description: String(a["description"]) } : {}),
        ...(a["default_agent_id"] ? { default_agent_id: String(a["default_agent_id"]) } : {}),
        ...(Array.isArray(a["allowed_agent_ids"]) ? { allowed_agent_ids: a["allowed_agent_ids"] } : {}),
      });
    },
    // Also makes a Space template's repeatable Project, such as one per client (Part 33).
    "project.create_from_template": async (a, c) => {
      const templateId = String(a["template_id"] ?? "").trim(), name = String(a["name"] ?? "").trim();
      if (!/^[a-z][a-z0-9_-]{1,63}$/.test(templateId) || !name) throw new Error("project.create_from_template requires template_id and name");
      return spacesCall(c, "POST", `/spaces/${c.env.spaceId}/project-templates/${templateId}/stamp`, { overrides: { name } });
    },
    "project.list": (_a, c) => spacesCall(c, "GET", `/spaces/${c.env.spaceId}/projects`),
    "project.configure": async (a, c) => {
      const { project_id, visibility, ...patch } = a;
      if (!project_id) throw new Error("project.configure requires project_id");
      if (visibility !== undefined) throw new Error("Bot visibility is owner-only and can no longer be configured.");
      return spacesCall(c, "PATCH", `/spaces/${c.env.spaceId}/projects/${String(project_id)}`, patch);
    },
    "agent.list": (_a, c) => spacesCall(c, "GET", `/spaces/${c.env.spaceId}/agent-definitions?space_id=${encodeURIComponent(c.env.spaceId)}`),
  },
  // See PrebuiltScript.paramHints's own doc (project-coordination.ts has the fuller story).
  paramHints: {
    "project.create": "name (string, REQUIRED). description (string, optional). " +
      "default_agent_id/allowed_agent_ids (optional). Requires an acting Space member to become the bot owner.",
    "project.create_from_template": "template_id (string, REQUIRED: a project template, or a pattern your Space template added such as client). name (string, REQUIRED).",
    "project.list": "no parameters.",
    "project.configure": "project_id (string, REQUIRED — the bot to change). Every other field " +
      "is a partial patch (e.g. name, description, status:\"archived\"). Visibility is not configurable.",
    "agent.list": "no parameters.",
  },
};
