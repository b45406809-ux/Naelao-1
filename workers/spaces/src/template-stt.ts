// Template dictation defaults (`stt.defaultModel` on a Space template and on each Project). Mirrors template-runtime-profile.ts:
// the declaration only NAMES a model from the full OpenRouter STT list. At activation it is admitted against the buyer's plan; a model the
// plan does not include is replaced by the plan default and the reason is returned to the owner (never a refusal, never spend).
// Storage: the Space's `config_json` (`productConfig.modelConfig.sttModel` / `projectSttModels[projectId]`), no migration.
import { resolveSttModel } from "@naelao/billing-core";
import { validateTemplateStt, type SpaceBlueprint } from "@naelao/agent-sdk";

/** Attach builder-declared dictation defaults to an export. `projectStt` is keyed by Project id; unknown ids are refused. */
export function attachBlueprintStt(source: SpaceBlueprint, space: unknown, projects: unknown): SpaceBlueprint {
  const blueprint = structuredClone(source);
  try {
    if (space !== undefined) blueprint.stt = validateTemplateStt(space);
    if (projects !== undefined) {
      if (!projects || typeof projects !== "object" || Array.isArray(projects)) throw new Error("template_stt_invalid");
      for (const [projectId, value] of Object.entries(projects)) {
        const project = blueprint.projects.find(item => item.id === projectId);
        if (!project) throw new Error("template_stt_project_unknown");
        project.stt = validateTemplateStt(value);
      }
    }
  } catch (error) {
    const code = (error as Error).message;
    throw new Error(code === "template_stt_model_unknown" || code === "template_stt_project_unknown" ? code : "template_stt_invalid");
  }
  return blueprint;
}

export interface TemplateSttDecision {
  scope: "space" | "project"; project_id: string | null; project_index: number | null;
  requested: string; applied: string;
  /** applied: the requested model. fallback: replaced by the plan default (see reason). */
  status: "applied" | "fallback"; reason: "not_in_plan" | "unknown_model" | null;
}

/** Pure admission of every declared dictation default against the tenant plan. */
export function evaluateTemplateStt(blueprint: SpaceBlueprint, plan: string): TemplateSttDecision[] {
  const decide = (scope: "space" | "project", requested: string, projectId: string | null, index: number | null): TemplateSttDecision => {
    const resolved = resolveSttModel({ plan, requested });
    return { scope, project_id: projectId, project_index: index, requested, applied: resolved.model, status: resolved.fellBackFrom ? "fallback" : "applied", reason: resolved.reason ?? null };
  };
  const decisions: TemplateSttDecision[] = [];
  if (blueprint.stt) decisions.push(decide("space", blueprint.stt.defaultModel, null, null));
  blueprint.projects.forEach((project, index) => { if (project.stt) decisions.push(decide("project", project.stt.defaultModel, project.id ?? project.name, index)); });
  return decisions;
}

export interface TemplateSttApplyResult extends TemplateSttDecision { stored: boolean; kept_existing?: boolean }

/** Store the admitted defaults. An owner's explicit Space choice is never overwritten by a template (kept_existing). Failure leaves the plan default. */
export async function applyTemplateStt(db: D1Database, tenantId: string, spaceId: string, decisions: readonly TemplateSttDecision[], projectIds: readonly string[]): Promise<TemplateSttApplyResult[]> {
  try {
    const row = await db.prepare("SELECT config_json FROM spaces WHERE id = ? AND tenant_id = ?").bind(spaceId, tenantId).first<{ config_json: string | null }>();
    if (!row) return decisions.map(decision => ({ ...decision, stored: false }));
    let config: { productConfig?: { modelConfig?: Record<string, unknown> } } & Record<string, unknown> = {};
    if (row.config_json) { try { config = JSON.parse(row.config_json); } catch { config = {}; } }
    const modelConfig: Record<string, unknown> = { ...(config.productConfig?.modelConfig ?? {}) };
    const projectModels: Record<string, string> = { ...((modelConfig.projectSttModels as Record<string, string> | undefined) ?? {}) };
    const results: TemplateSttApplyResult[] = [];
    for (const decision of decisions) {
      if (decision.scope === "space") {
        if (typeof modelConfig.sttModel === "string") { results.push({ ...decision, stored: false, kept_existing: true }); continue; }
        modelConfig.sttModel = decision.applied; results.push({ ...decision, stored: true });
      } else {
        const projectId = decision.project_index === null ? undefined : projectIds[decision.project_index];
        if (!projectId) { results.push({ ...decision, stored: false }); continue; }
        projectModels[projectId] = decision.applied; results.push({ ...decision, stored: true });
      }
    }
    if (Object.keys(projectModels).length) modelConfig.projectSttModels = projectModels;
    config.productConfig = { ...(config.productConfig ?? {}), modelConfig };
    await db.prepare("UPDATE spaces SET config_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?").bind(JSON.stringify(config), new Date().toISOString(), spaceId, tenantId).run();
    return results;
  } catch { return decisions.map(decision => ({ ...decision, stored: false })); }
}
