import { parseScheduledJobRulesV1 } from "@naelao/security";
import { validateCronExpression } from "@naelao/events";
import { insertScheduledJobRow } from "./scheduled-job-dao.js";
import { isIanaTimeZone, recordInitialScheduledJobRevision } from "./routes/scheduled-job-revisions.js";
import { blueprintScheduledJobs, STARTER_TEMPLATE_IDS, validateBlueprintBusinessRoles, validateBlueprintSubspaceRoles, type BlueprintSubspaceRolesV1, validateBlueprintSetupSchema, validateBlueprintRequiredApps, type BlueprintRequiredApp, type AssistantChannelTemplateDefaults, type BlueprintBusinessRoleResourceRefV1, type SpaceBlueprint } from "@naelao/agent-sdk";

export interface BlueprintActivationDependency {
  extension_id: string;
  status:
    | "installed"
    | "version_unpinned"
    | "disabled"
    | "not_active"
    | "installable"
    | "unavailable"
    | "version_mismatch";
  required_version?: string;
  available_version?: string;
  required_digest?: string;
  available_digest?: string;
  /** Declared runtime surface only; it does not imply that the dependency will be granted. */
  summary?: import("./extension-activation-summary.js").ExtensionActivationSummary;
}

export interface BlueprintActivationPreview {
  ready: boolean;
  projects: Array<{ project_id: string; project_name: string }>;
  /** Signed template proposals surfaced for owner review; never applied as grants here. */
  business_roles: Array<{ id: string; name: Record<string, string>; description: Record<string, string> | null;
    recommended_space_role: "member" | "admin" | null; resource_requests: NonNullable<SpaceBlueprint["businessRoles"]>[number]["resourceRequests"];
    resource_reviews: Array<{ resource: BlueprintBusinessRoleResourceRefV1;
      availability: "planned_project" | "installed" | "available_in_catalog" | "declared_only" | "unavailable" | "resource_not_declared" | "unsupported";
      requested_actions: string[]; declared_actions: string[]; effective_role_actions: string[];
      access_state: "not_granted_by_proposal"; grants_applied: false; cost_estimate: null; cost_reason: "no_role_budget_rate_contract" }>;
    assistant: NonNullable<SpaceBlueprint["businessRoles"]>[number]["assistant"] | null;
    onboarding_steps: NonNullable<SpaceBlueprint["businessRoles"]>[number]["onboardingSteps"];
    spending_suggestion: NonNullable<SpaceBlueprint["businessRoles"]>[number]["spendingSuggestion"] | null;
    status: "proposal_requires_owner_review"; grants_applied: false }>;
  /** Symbolic roles and route proposals declared by the template. Never grants or routes; the owner maps and approves. */
  subspace_roles: BlueprintSubspaceRolesV1["roles"];
  route_proposals: BlueprintSubspaceRolesV1["proposals"];
  coordination_defaults: SpaceBlueprint["coordinationDefaults"] | null;
  expected_usage_defaults: SpaceBlueprint["expectedUsage"] | null;
  dependencies: BlueprintActivationDependency[];
  extension_connections: Array<{ extension_id: string; connection_id: string; provider: string; purpose: string; required: boolean; status: "unsupported" | "optional_unsupported" }>;
  extension_requirements: {
    knowledge: Array<{ extension_id: string; knowledge_id: string; purpose: string; access: "member_only" | "owner_published_external"; required: boolean; status: "available" | "unavailable"; package_purpose?: string }>;
    actions: Array<{ extension_id: string; primitive_id: string; scope: string; resource: string; action: string; purpose: string; required: boolean; status: "available" | "unavailable" }>;
  };
  runtime_requirements: Array<{ project_id: string; runtime_id: string; required: boolean; status: "installable" | "unavailable" | "deferred"; reason: "runtime_provisioning_unavailable" | "owner_approval_required" | "runtime_not_deployed" | "project_runtime_profile_required" | "runtime_capability_mismatch" | "subscription_plan_required" | "subscription_resource_limit" | "subscription_slot_limit" | "project_execution_ceiling_required" | "optional_runtime_omitted"; project_slots_required?: number; project_slots_limit?: number; resources?: { cpu_cores: number; memory_mb: number } }>;
  /** Apps to connect after installing, with the customer's own account (Part 33). */
  required_apps: BlueprintRequiredApp[];
  setup_credentials: Array<{
    name: string;
    description: string;
    required: boolean;
  }>;
  setup_schema_version: 1 | 2 | null;
  setup_fields: ReturnType<typeof validateBlueprintSetupSchema>;
  /** Recurring work the template adds. Always created paused. */
  scheduled_jobs: Array<{ project_id: string; id: string; name: string; cron_expression: string; tz: string; enabled: false }>;
  assistant_channel_defaults: Pick<AssistantChannelTemplateDefaults, "spaceAssistant" | "projectAssistants"> | null;
  blockers: string[];
  requires_human_activation: true;
  installs_or_grants_applied: false;
}

/** Read-only, target-Space-specific preview. It never installs dependencies or grants access. */
export function previewBlueprintActivation(
  blueprint: SpaceBlueprint,
  installedExtensions: ReadonlyMap<
    string,
    { version: string | null; digest: string | null; status?: string; summary?: BlueprintActivationDependency["summary"] }
  >,
  installableExtensions: ReadonlyMap<
    string,
    { version: string; digest: string; summary?: BlueprintActivationDependency["summary"] }
  >,
  runtimeInstallability: ReadonlyMap<string, { installable: boolean; reason?: BlueprintActivationPreview["runtime_requirements"][number]["reason"]; projectSlotsRequired?: number; projectSlotsLimit?: number; resources?: { cpuCores: number; memoryMb: number } }> = new Map()
): BlueprintActivationPreview {
  let businessRoleProposals: NonNullable<SpaceBlueprint["businessRoles"]> = [];
  if (blueprint.businessRolesSchemaVersion !== undefined || blueprint.businessRoles !== undefined) {
    if (blueprint.businessRolesSchemaVersion !== 1) throw new Error("Unsupported business role schema version");
    businessRoleProposals = validateBlueprintBusinessRoles(blueprint.businessRoles, { projects: blueprint.projects,
      requiredExtensions: blueprint.requiredExtensions ?? [],
      ...(blueprint.extensionRequirements ? { extensionRequirements: blueprint.extensionRequirements } : {}) });
  }
  let subspaceRoles: BlueprintSubspaceRolesV1 = { roles: [], proposals: [] };
  if (blueprint.subspaceRolesSchemaVersion !== undefined || blueprint.subspaceRoles !== undefined || blueprint.subspaceRouteProposals !== undefined) {
    if (blueprint.subspaceRolesSchemaVersion !== 1) throw new Error("Unsupported subspace roles schema version");
    subspaceRoles = validateBlueprintSubspaceRoles({
      ...(blueprint.subspaceRoles !== undefined ? { roles: blueprint.subspaceRoles } : {}),
      ...(blueprint.subspaceRouteProposals !== undefined ? { proposals: blueprint.subspaceRouteProposals } : {}) });
  }
  const dependencies = [...new Set(blueprint.requiredExtensions ?? [])]
    .sort()
    .map((extension_id) => {
      const requiredVersion =
        blueprint.requiredExtensionVersions?.[extension_id];
      const installed = installedExtensions.get(extension_id);
      const installable = installableExtensions.get(extension_id);
      const isInstalled = installedExtensions.has(extension_id);
      const availableVersion = isInstalled
        ? (installed?.version ?? undefined)
        : installable?.version;
      const availableDigest = isInstalled
        ? (installed?.digest ?? undefined)
        : installable?.digest;
      const requiredDigest = blueprint.requiredExtensionDigests?.[extension_id];
      const summary = isInstalled ? installed?.summary : installable?.summary;
      const versionMatches =
        !requiredVersion || availableVersion === requiredVersion;
      const digestMatches =
        !requiredDigest || availableDigest === requiredDigest;
      const status = isInstalled
        ? installed?.status === "disabled"
          ? ("disabled" as const)
          : installed?.status !== "active"
            ? ("not_active" as const)
          : !requiredVersion
            ? ("version_unpinned" as const)
          : versionMatches && digestMatches
            ? ("installed" as const)
            : ("version_mismatch" as const)
        : installable
          ? !requiredVersion
            ? ("version_unpinned" as const)
          : versionMatches && digestMatches
            ? ("installable" as const)
            : ("version_mismatch" as const)
          : ("unavailable" as const);
      return {
        extension_id,
        status,
        ...(requiredVersion ? { required_version: requiredVersion } : {}),
        ...(availableVersion ? { available_version: availableVersion } : {}),
        ...(requiredDigest ? { required_digest: requiredDigest } : {}),
        ...(availableDigest ? { available_digest: availableDigest } : {}),
        ...(summary ? { summary } : {}),
      };
    });
  const businessRoleResourceReview = (resource: BlueprintBusinessRoleResourceRefV1,
    actions: string[]) => {
    const extId = "extensionId" in resource ? resource.extensionId : null;
    const dependency = extId ? dependencies.find(item => item.extension_id === extId) : undefined;
    const summary = dependency?.summary;
    let availability: BlueprintActivationPreview["business_roles"][number]["resource_reviews"][number]["availability"];
    let targetPrimitives = resource.kind === "extension" ? summary?.primitives ?? [] : [];
    if (resource.kind === "project") availability = blueprint.projects.some(project => (project.id ?? project.name) === resource.projectId) ? "planned_project" : "unsupported";
    else if (!dependency || ["unavailable", "version_mismatch", "version_unpinned", "disabled", "not_active"].includes(dependency.status)) availability = "unavailable";
    else if (dependency.status === "installable") availability = "available_in_catalog";
    else {
      if (resource.kind === "extension") availability = "installed";
      else if (resource.kind === "microapp") {
        targetPrimitives = (summary?.primitives ?? []).filter(item => item.id === resource.microappId && item.kind === "canvas");
        availability = targetPrimitives.length ? "installed" : "resource_not_declared";
      } else if (resource.kind === "knowledge") {
        availability = summary?.knowledge.some(item => item.id === resource.knowledgeId) ? "declared_only" : "resource_not_declared";
      } else if (resource.kind === "collection") {
        availability = summary?.knowledge.some(item => item.id === resource.collectionId) ? "declared_only" : "resource_not_declared";
      } else availability = "unsupported"; // No shared-record ACL contract exists yet.
    }
    const declaredActions = [...new Set(targetPrimitives.flatMap(item => item.permission_grants.map(grant => grant.action))
      .filter(action => actions.includes(action)))].sort();
    return { resource, availability, requested_actions: [...actions], declared_actions: declaredActions,
      // The proposal itself never creates role permissions. Other independent host grants are not
      // inferred here; TBR06/TBR07 must define their review and composition before they can resolve.
      effective_role_actions: [], access_state: "not_granted_by_proposal" as const, grants_applied: false as const,
      cost_estimate: null, cost_reason: "no_role_budget_rate_contract" as const };
  };
  const blockers = dependencies
    .filter(
      (item) =>
        item.status === "unavailable" ||
        item.status === "version_mismatch" ||
        item.status === "version_unpinned" ||
        item.status === "disabled" ||
        item.status === "not_active"
    )
    .map((item) =>
      item.status === "version_mismatch"
        ? `required_extension_version_mismatch:${item.extension_id}`
        : item.status === "version_unpinned"
          ? `required_extension_version_unpinned:${item.extension_id}`
        : item.status === "disabled"
          ? `required_extension_disabled:${item.extension_id}`
          : item.status === "not_active"
            ? `required_extension_not_active:${item.extension_id}`
          : `required_extension_unavailable:${item.extension_id}`
    );
  const extension_connections = dependencies.flatMap(dependency => (dependency.summary?.connections ?? []).map(connection => ({
    extension_id: dependency.extension_id,
    connection_id: connection.id,
    provider: connection.provider,
    purpose: connection.purpose,
    required: connection.required,
    // Provider connections currently bind to project installations. Space Template dependencies
    // are SPACE_SHARED, and do not yet have a provider-connection lifecycle.
    status: (connection.required ? "unsupported" : "optional_unsupported") as "unsupported" | "optional_unsupported",
  })));
  for (const connection of extension_connections) if (connection.required)
    blockers.push(`required_space_extension_connection_unsupported:${connection.extension_id}:${connection.connection_id}`);
  const extensionRequirements = blueprint.extensionRequirements;
  const extensionById = new Map(dependencies.map(dependency => [dependency.extension_id, dependency]));
  const knowledgeRequirements = (extensionRequirements?.knowledge ?? []).map(requirement => {
    const dependency = extensionById.get(requirement.extensionId);
    const declaration = dependency?.summary?.knowledge?.find(item => item.id === requirement.knowledgeId && item.access === requirement.access);
    const status = declaration ? "available" as const : "unavailable" as const;
    if (requirement.required && !declaration) blockers.push(`required_blueprint_knowledge_unavailable:${requirement.extensionId}:${requirement.knowledgeId}`);
    return { extension_id: requirement.extensionId, knowledge_id: requirement.knowledgeId, purpose: requirement.purpose,
      access: requirement.access, required: requirement.required, status, ...(declaration ? { package_purpose: declaration.purpose } : {}) };
  });
  const actionRequirements = (extensionRequirements?.actions ?? []).map(requirement => {
    const dependency = extensionById.get(requirement.extensionId);
    const primitive = dependency?.summary?.primitives.find(item => item.id === requirement.primitiveId);
    const declaration = primitive?.permission_grants?.some(grant => grant.scope === requirement.scope
      && grant.resource === requirement.resource && grant.action === requirement.action);
    const status = declaration ? "available" as const : "unavailable" as const;
    if (requirement.required && !declaration) blockers.push(`required_blueprint_action_unavailable:${requirement.extensionId}:${requirement.primitiveId}:${requirement.action}`);
    return { extension_id: requirement.extensionId, primitive_id: requirement.primitiveId, scope: requirement.scope,
      resource: requirement.resource, action: requirement.action, purpose: requirement.purpose, required: requirement.required, status };
  });
  const runtime_requirements = blueprint.projects.flatMap(project => (project.runtimeRequirements ?? []).map(requirement => {
    const project_id = project.id ?? project.name;
    const key = `${project_id}:${requirement.id}`;
    const availability = runtimeInstallability.get(key);
    const installable = availability?.installable === true;
    return {
      project_id, runtime_id: requirement.id, required: requirement.required,
      status: (requirement.required ? installable ? "installable" : "unavailable" : "deferred") as "installable" | "unavailable" | "deferred",
      reason: requirement.required ? installable ? "owner_approval_required" as const : availability?.reason ?? "runtime_provisioning_unavailable" as const : "optional_runtime_omitted" as const,
      ...(requirement.required && availability?.projectSlotsRequired !== undefined ? { project_slots_required: availability.projectSlotsRequired } : {}),
      ...(requirement.required && availability?.projectSlotsLimit !== undefined ? { project_slots_limit: availability.projectSlotsLimit } : {}),
      ...(requirement.required && availability?.resources ? { resources: { cpu_cores: availability.resources.cpuCores, memory_mb: availability.resources.memoryMb } } : {}),
    };
  }));
  for (const requirement of runtime_requirements) if (requirement.required && requirement.status === "unavailable")
    blockers.push(`required_runtime_unavailable:${requirement.project_id}:${requirement.runtime_id}`);
  const { spaceAssistant, projectAssistants } = blueprint.assistantChannels ?? {};
  const assistant_channel_defaults = spaceAssistant || projectAssistants
    ? { ...(spaceAssistant ? { spaceAssistant } : {}), ...(projectAssistants ? { projectAssistants } : {}) }
    : null;
  return {
    ready: blockers.length === 0,
    projects: blueprint.projects.map(project => ({ project_id: project.id ?? project.name, project_name: project.name })),
    business_roles: businessRoleProposals.map(role => ({ id: role.id, name: role.name, description: role.description ?? null,
      recommended_space_role: role.recommendedSpaceRole ?? null, resource_requests: role.resourceRequests,
      resource_reviews: (role.resourceRequests ?? []).map(request => businessRoleResourceReview(request.resource, request.actions)),
      assistant: role.assistant ?? null, onboarding_steps: role.onboardingSteps ?? [], spending_suggestion: role.spendingSuggestion ?? null,
      status: "proposal_requires_owner_review" as const, grants_applied: false as const })),
    subspace_roles: subspaceRoles.roles,
    route_proposals: subspaceRoles.proposals,
    coordination_defaults: blueprint.coordinationDefaults ? structuredClone(blueprint.coordinationDefaults) : null,
    expected_usage_defaults: blueprint.expectedUsage ? structuredClone(blueprint.expectedUsage) : null,
    dependencies,
    extension_connections,
    extension_requirements: { knowledge: knowledgeRequirements, actions: actionRequirements },
    runtime_requirements,
    required_apps: validateBlueprintRequiredApps(blueprint.requiredApps ?? []),
    setup_credentials: (blueprint.requiredCredentials ?? []).map(
      ({ name, description, required }) => ({ name, description, required })
    ),
    setup_schema_version: blueprint.setupSchemaVersion ?? null,
    setup_fields: validateBlueprintSetupSchema(blueprint),
    scheduled_jobs: blueprint.projects.flatMap(project => templateJobs(project).map(job =>
      ({ project_id: project.id ?? project.name, id: job.id, name: job.name, cron_expression: job.cron, tz: job.tz, enabled: false as const }))),
    assistant_channel_defaults,
    blockers,
    requires_human_activation: true,
    installs_or_grants_applied: false,
  };
}

/** The jobs of one Project that can really be scheduled: valid cron and zone. */
function templateJobs(project: SpaceBlueprint["projects"][number]) {
  return blueprintScheduledJobs(project).map(job => ({ ...job, tz: job.tz ?? "UTC" }))
    .filter(job => validateCronExpression(job.cron) === null && isIanaTimeZone(job.tz));
}

/**
 * After a template is installed: add its jobs, paused and with no allowed actions, so nothing runs or goes
 * out until the owner switches it on; and start the time-to-first-success clock for a starter (11.G3).
 * Safe to repeat: job ids come from the Space, template, Project and job.
 */
export async function activateBlueprintStarter(db: D1Database, input: {
  spaceId: string; tenantId: string; userId: string; blueprint: SpaceBlueprint; projectIds: readonly string[]; now?: number;
}): Promise<{ scheduled_jobs_created: number }> {
  const { spaceId, tenantId, userId, blueprint } = input;
  const now = input.now ?? Date.now();
  const createdAt = new Date(now).toISOString();
  let created = 0;
  for (const [index, project] of blueprint.projects.entries()) {
    const projectId = input.projectIds[index];
    if (!projectId) continue;
    for (const job of templateJobs(project)) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([spaceId, blueprint.id, projectId, job.id])));
      const id = `tpl-${Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
      const rules = parseScheduledJobRulesV1({ max_run_credits: 50, allowed_actions: [], quiet_hours: null });
      if (!rules.ok) throw new Error(rules.reason);
      created += await insertScheduledJobRow(db, {
        id, spaceId, tenantId, projectId, name: job.name, cronExpression: job.cron, scriptName: "", paramsJson: "{}",
        agentId: null, goal: job.goal, quietHoursStart: null, quietHoursEnd: null, quietHoursTimezone: "UTC",
        approvedActionsJson: "[]", maxRunCredits: 0, enabled: false, createdAt, createdByUserId: userId, workflowTemplateId: null,
      });
      // Also repairs a job whose first attempt stopped between the row and its revision.
      const row = await db.prepare("SELECT active_revision_id FROM scheduled_jobs WHERE id = ? AND space_id = ? AND tenant_id = ?")
        .bind(id, spaceId, tenantId).first<{ active_revision_id: string | null }>();
      if (row && !row.active_revision_id && !await recordInitialScheduledJobRevision(db, {
        jobId: id, ownerUserId: null, creatorIsManager: true, actorUserId: userId, cron: job.cron, tz: job.tz,
        goal: job.goal, rules: rules.rules, enabled: false, nowMs: now,
      })) throw new Error("template_schedule_not_recorded");
    }
  }
  if (STARTER_TEMPLATE_IDS.includes(blueprint.id)) await db.prepare(
    `UPDATE spaces SET config_json = json_set(COALESCE(config_json,'{}'), '$.starter_at', ?)
     WHERE id = ? AND tenant_id = ? AND json_extract(COALESCE(config_json,'{}'), '$.starter_at') IS NULL`,
  ).bind(now, spaceId, tenantId).run();
  return { scheduled_jobs_created: created };
}

/** 11.G3: milliseconds from taking a starter to the first answered task. Kept once; null if no starter was taken. */
export async function recordFirstSuccess(db: D1Database, input: { spaceId: string; tenantId: string; now?: number }): Promise<{ first_success_ms: number | null }> {
  const { spaceId, tenantId } = input;
  const written = await db.prepare(
    `UPDATE spaces SET config_json = json_set(config_json, '$.first_success_ms', ? - json_extract(config_json, '$.starter_at'))
     WHERE id = ? AND tenant_id = ? AND json_extract(config_json, '$.starter_at') IS NOT NULL
       AND json_extract(config_json, '$.first_success_ms') IS NULL`,
  ).bind(input.now ?? Date.now(), spaceId, tenantId).run();
  const row = await db.prepare("SELECT json_extract(config_json, '$.first_success_ms') AS ms FROM spaces WHERE id = ? AND tenant_id = ?")
    .bind(spaceId, tenantId).first<{ ms: number | null }>();
  const ms = row?.ms ?? null;
  if (written.meta.changes && ms !== null) console.log(JSON.stringify({ event: "onboarding_first_success", spaceId, ms }));
  return { first_success_ms: ms };
}
