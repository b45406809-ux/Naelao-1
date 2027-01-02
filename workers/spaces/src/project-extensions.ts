/** The add-ons active in one Project whose release still verifies, with the gadgets they declare. How add-ons that
 * share a Project find each other: the store a screen reads from, and the pages that plug into a members' site. */
import type { GadgetContract } from "@naelao/agent-sdk";
import { getDOName } from "@naelao/crypto";
import { upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import type { Env } from "./index.js";

export interface ProjectExtension { installationId: string; extensionId: string; instanceKey: string; capabilities: string[]; gadgets: GadgetContract[]; reads: string[] }

export async function projectExtensions(env: Env, tenantId: string, spaceId: string, projectId: string): Promise<ProjectExtension[]> {
  const stub = env.SPACE_DO.get(env.SPACE_DO.idFromName(await getDOName("space", spaceId, tenantId, env.PLATFORM_SECRET)));
  const ask = async <T>(path: string, query: Record<string, string>): Promise<T | null> => {
    const response = await traced(stub).fetch(await upgradeInternalRequest(new Request(`http://space-do/${path}?${new URLSearchParams(query)}`), env.PLATFORM_SECRET));
    return response.ok ? response.json<T>() : null;
  };
  const listed = await ask<{ installations: Array<{ instance_id: string; project_id: string | null; status: string; scope: string }> }>(
    "extension-installations", { extension_id: "__all__", tenant_id: tenantId, space_id: spaceId });
  const rows = (listed?.installations ?? []).filter(row => row.project_id === projectId && row.status === "active" && row.scope === "PROJECT_BOUND");
  // Checked at the same time, kept in the order they were listed.
  const found = await Promise.all(rows.map(async (row): Promise<ProjectExtension | null> => {
    const value = await ask<{ instance?: { instance_key?: string | null };
      manifest?: { id?: string; capabilityRequirements?: string[]; bundle?: { primitives?: Array<{ kind: string; gadgetReads?: Array<{ from?: string }> }> } };
      release?: { signatureValid?: boolean; dependenciesResolved?: boolean; publisher?: { keyId?: string; revoked?: boolean } } | null }>(
      "workflow-installation", { instance_id: row.instance_id, tenant_id: tenantId, space_id: spaceId });
    if (!value?.manifest?.id || value.release?.signatureValid !== true || value.release.dependenciesResolved !== true || value.release.publisher?.revoked) return null;
    if (value.release.publisher?.keyId && !await env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
      WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`).bind(tenantId, spaceId, value.release.publisher.keyId).first()) return null;
    return { installationId: row.instance_id, extensionId: value.manifest.id, instanceKey: value.instance?.instance_key || "default",
      capabilities: value.manifest.capabilityRequirements ?? [],
      gadgets: (value.manifest.bundle?.primitives ?? []).filter(part => part.kind === "gadget") as GadgetContract[],
      reads: [...new Set((value.manifest.bundle?.primitives ?? []).flatMap(part => (part.gadgetReads ?? []).flatMap(grant => grant.from ? [grant.from] : [])))] };
  }));
  return found.filter(item => item !== null);
}
