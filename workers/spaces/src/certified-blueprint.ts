import { BUILT_IN_SPACE_TEMPLATES, type SpaceBlueprint } from "@naelao/agent-sdk";
import { verifyArtifactCertificate, type ConformanceCertificate } from "@naelao/security";

export interface CertifiedBlueprintEnvelope {
  blueprint: SpaceBlueprint;
  conformanceCertificate: ConformanceCertificate;
  /** Ships with Naelao: trusted as our own code, with no conformance receipt and no license. */
  builtIn?: true;
}

export function builtInTemplate(env: { REFERENCE_TEMPLATES_ENABLED?: string }, blueprintId: string): SpaceBlueprint | undefined {
  return env.REFERENCE_TEMPLATES_ENABLED === "true" ? BUILT_IN_SPACE_TEMPLATES.find((item) => item.id === blueprintId) : undefined;
}

/** A published artifact needs its state-delta receipt; a built-in one is the code we deployed. */
export async function trustedBlueprintSource(value: CertifiedBlueprintEnvelope, artifact: unknown, secret: string): Promise<boolean> {
  return value.builtIn === true || verifyArtifactCertificate(artifact, value.conformanceCertificate, secret, "state-delta");
}

/**
 * Resolve a publisher artifact from its tenant namespace. The unscoped key is read only for
 * deployments created before tenant namespaces existed; callers still verify the certificate
 * issuer and the marketplace fork bytes before allowing activation.
 */
export async function loadCertifiedBlueprint(
  env: { PLATFORM_DB: D1Database; SCRIPTS_R2?: R2Bucket; REFERENCE_TEMPLATES_ENABLED?: string },
  tenantId: string,
  blueprintId: string,
): Promise<CertifiedBlueprintEnvelope | null> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tenantId) || tenantId.includes("..") ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(blueprintId) || blueprintId.includes("..")) {
    return null;
  }
  // Before storage, so no stored object can stand in for a built-in id.
  const shipped = builtInTemplate(env, blueprintId);
  if (shipped) return { blueprint: JSON.parse(JSON.stringify(shipped)) as SpaceBlueprint, builtIn: true,
    conformanceCertificate: { issuerTenantId: tenantId, signature: "" } as ConformanceCertificate };
  if (env.SCRIPTS_R2) {
    for (const key of [`blueprints/${tenantId}/${blueprintId}.json`, `blueprints/${blueprintId}.json`]) {
      const object = await env.SCRIPTS_R2.get(key);
      if (!object) continue;
      try {
        const value = await object.json<CertifiedBlueprintEnvelope>();
        if (value?.blueprint?.id === blueprintId && value.conformanceCertificate) return value;
      } catch {
        // A malformed legacy object must not block the tenant's valid D1 license fallback.
      }
    }
  }
  const fork = await env.PLATFORM_DB.prepare(
    `SELECT f.artifact_json,f.certificate_json FROM marketplace_forks f
     JOIN marketplace_listings l ON l.id=f.listing_id
     WHERE f.tenant_id=? AND f.blueprint_id=? AND l.status='published' LIMIT 1`,
  ).bind(tenantId, blueprintId).first<{ artifact_json: string; certificate_json: string }>();
  if (!fork) return null;
  try {
    const blueprint = JSON.parse(fork.artifact_json) as SpaceBlueprint;
    const conformanceCertificate = JSON.parse(fork.certificate_json) as ConformanceCertificate;
    if (blueprint.id !== blueprintId) return null;
    return { blueprint, conformanceCertificate };
  } catch {
    return null;
  }
}

export function certifiedBlueprintKey(tenantId: string, blueprintId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tenantId) || tenantId.includes("..") ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(blueprintId) || blueprintId.includes("..")) {
    throw new Error("invalid_certified_blueprint_scope");
  }
  return `blueprints/${tenantId}/${blueprintId}.json`;
}
