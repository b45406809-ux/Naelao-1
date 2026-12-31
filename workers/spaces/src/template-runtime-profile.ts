// MS-51: template-declared Project runtime (approved image profile + size) behind TEMPLATE_RUNTIME_PROFILE_ENABLED.
// This adds no allocation path. A Project still has exactly one DynamicSandboxDO container. Activation only writes the
// Project's existing `project_main_runtime_profiles` row through the Agents owner route (same plan, image-eligibility and
// size checks and audit as the settings UI), and the existing allocation admission and meter bill whatever that row names.
// Builders can name only an eligible approved image profile id; packages and setup scripts are rejected by the SDK validator.
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { admitTemplateRuntimeSize, isExecutionProfileName, EXECUTION_PROFILE_NAMES, executionProfileCreditsPerHour, minimumPlanForExecutionProfile, type ExecutionProfileName } from "@naelao/entitlements";
import { validateTemplateProjectRuntime, type SpaceBlueprint, type TemplateProjectRuntime } from "@naelao/agent-sdk";
import { traced } from "@naelao/tracing";

export interface TemplateRuntimeEnv {
  PLATFORM_SECRET: string;
  AGENTS_WORKER?: Fetcher;
  TEMPLATE_RUNTIME_PROFILE_ENABLED?: string;
}
export const templateRuntimeProfileEnabled = (env: Pick<TemplateRuntimeEnv, "TEMPLATE_RUNTIME_PROFILE_ENABLED">) =>
  env.TEMPLATE_RUNTIME_PROFILE_ENABLED === "true";

export interface ApprovedImageProfile { id: string; capabilities: string[]; minimumProfile: ExecutionProfileName }

/** The operator-approved, deployed Project image profiles (Agents `/container-images`). Null when Agents cannot say: fail closed. */
export async function loadApprovedImageProfiles(env: TemplateRuntimeEnv): Promise<ApprovedImageProfile[] | null> {
  if (!env.AGENTS_WORKER) return null;
  try {
    const response = await traced(env.AGENTS_WORKER).fetch(new Request("http://agents-worker/container-images"));
    if (!response.ok) return null;
    const body = await response.json<{ project_runtime_profiles?: unknown }>();
    if (!Array.isArray(body.project_runtime_profiles) || body.project_runtime_profiles.length > 100) return null;
    const profiles: ApprovedImageProfile[] = [];
    for (const item of body.project_runtime_profiles as Array<Record<string, unknown>>) {
      if (!item || typeof item.id !== "string" || !isExecutionProfileName(item.minimum_profile) || !Array.isArray(item.capabilities)) return null;
      profiles.push({ id: item.id, capabilities: item.capabilities.filter((value): value is string => typeof value === "string"), minimumProfile: item.minimum_profile });
    }
    return profiles;
  } catch { return null; }
}

/** Attach builder-declared runtimes, keyed by Project id, to an export. Unknown Project ids are refused. */
export function attachBlueprintRuntimeProfiles(source: SpaceBlueprint, input: unknown): SpaceBlueprint {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("blueprint_runtime_profile_invalid");
  const blueprint = structuredClone(source);
  for (const [projectId, value] of Object.entries(input)) {
    const project = blueprint.projects.find(item => item.id === projectId);
    if (!project) throw new Error("blueprint_runtime_profile_project_unknown");
    try { project.runtime = validateTemplateProjectRuntime(value); }
    catch (error) { throw new Error((error as Error).message === "template_project_runtime_install_unsupported" ? "blueprint_runtime_install_unsupported" : "blueprint_runtime_profile_invalid"); }
  }
  return blueprint;
}

/** Publish gate: every declared image must be an eligible approved profile and the size must fit it. Fills in the image minimum size
 *  so the Marketplace listing can show an exact plan floor and credit rate without asking Agents. */
export function normalizeBlueprintRuntimeProfiles(source: SpaceBlueprint, approved: readonly ApprovedImageProfile[]): SpaceBlueprint {
  const blueprint = structuredClone(source);
  for (const project of blueprint.projects) {
    if (!project.runtime) continue;
    const image = approved.find(item => item.id === project.runtime!.imageProfile);
    if (!image) throw new Error("template_runtime_image_not_approved");
    const size = project.runtime.sizeProfile ?? image.minimumProfile;
    if (EXECUTION_PROFILE_NAMES.indexOf(size) < EXECUTION_PROFILE_NAMES.indexOf(image.minimumProfile)) throw new Error("template_runtime_size_below_image_minimum");
    project.runtime = { ...project.runtime, sizeProfile: size };
  }
  return blueprint;
}

export type TemplateRuntimeDecisionReason = "image_profile_unavailable" | "size_below_image_minimum" | "plan_required";
export interface TemplateRuntimeDecision {
  project_id: string; project_index: number;
  image_profile: string; size_profile: ExecutionProfileName | null; capabilities: string[];
  required: boolean;
  /** selected: will be applied after approval. blocked: a required runtime cannot be admitted. downgraded: optional runtime skipped, default runtime kept. */
  status: "selected" | "blocked" | "downgraded";
  reason: TemplateRuntimeDecisionReason | null;
  minimum_plan: string | null; credits_per_hour: number | null;
}

/** Admission for every declaring Project against the tenant plan and the approved profiles. Pure; nothing is written. */
export function evaluateTemplateRuntimeProfiles(blueprint: SpaceBlueprint, plan: string, approved: readonly ApprovedImageProfile[]): TemplateRuntimeDecision[] {
  const decisions: TemplateRuntimeDecision[] = [];
  blueprint.projects.forEach((project, index) => {
    const runtime: TemplateProjectRuntime | undefined = project.runtime;
    if (!runtime) return;
    const required = runtime.required !== false;
    const base = { project_id: project.id ?? project.name, project_index: index, image_profile: runtime.imageProfile, required };
    const image = approved.find(item => item.id === runtime.imageProfile);
    const decide = (reason: TemplateRuntimeDecisionReason, size: ExecutionProfileName | null): TemplateRuntimeDecision => ({
      ...base, size_profile: size, capabilities: image?.capabilities ?? [], status: required ? "blocked" : "downgraded", reason,
      minimum_plan: size ? minimumPlanForExecutionProfile(size) : null, credits_per_hour: size ? executionProfileCreditsPerHour(size) : null });
    if (!image) { decisions.push(decide("image_profile_unavailable", runtime.sizeProfile ?? null)); return; }
    const admission = admitTemplateRuntimeSize({ plan, sizeProfile: runtime.sizeProfile, imageMinimumProfile: image.minimumProfile });
    decisions.push(admission.ok
      ? { ...base, size_profile: admission.sizeProfile, capabilities: image.capabilities, status: "selected", reason: null, minimum_plan: admission.minimumPlan, credits_per_hour: admission.creditsPerHour }
      : decide(admission.reason, admission.sizeProfile));
  });
  return decisions;
}

export interface TemplateRuntimeApplyResult {
  project_id: string;
  project_label: string;
  image_profile: string;
  size_profile: ExecutionProfileName;
  status: "applied" | "retry_required";
  error_code?: string;
}

/** Select the admitted profile for each created Project through the Agents owner route. A failure leaves the Project on the default runtime. */
export async function applyTemplateRuntimeProfiles(env: TemplateRuntimeEnv, caller: { tenantId: string; userId: string; role: string }, spaceId: string,
  selections: ReadonlyArray<{ projectId: string; label: string; imageProfile: string; sizeProfile: ExecutionProfileName }>): Promise<TemplateRuntimeApplyResult[]> {
  const results: TemplateRuntimeApplyResult[] = [];
  for (const selection of selections) {
    const result = { project_id: selection.projectId, project_label: selection.label, image_profile: selection.imageProfile, size_profile: selection.sizeProfile };
    if (!env.AGENTS_WORKER) { results.push({ ...result, status: "retry_required", error_code: "runtime_profile_unavailable" }); continue; }
    try {
      const response = await traced(env.AGENTS_WORKER).fetch(await signInternalRequest(new Request(`http://agents/spaces/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(selection.projectId)}/main-runtime-profile`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": caller.tenantId, "x-naelao-user-id": caller.userId, "x-naelao-role": caller.role,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, caller.tenantId) },
        body: JSON.stringify({ profile: selection.sizeProfile, image_profile_id: selection.imageProfile, expected_version: 0 }),
      }), env.PLATFORM_SECRET));
      if (response.ok) { results.push({ ...result, status: "applied" }); continue; }
      const body = await response.json<{ error_code?: string }>().catch(() => ({} as { error_code?: string }));
      results.push({ ...result, status: "retry_required", error_code: body.error_code ?? `status_${response.status}` });
    } catch { results.push({ ...result, status: "retry_required", error_code: "runtime_profile_unavailable" }); }
  }
  return results;
}
