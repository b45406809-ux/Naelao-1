// Platform owner API for plan classes (the operator-editable plan catalog).
//   GET  /v1/platform/plan-classes                       → { classes, can_edit }
//   PUT  /v1/platform/plan-classes/:classId              → { class } | 400 plan_class_invalid { errors }
//   POST /v1/platform/plan-classes/:classId/archive|unarchive
//   GET  /v1/platform/plan-classes/:classId/revisions    → { revisions }
import type { PlanClass } from "@naelao/billing-core";
import { ApiRequestError, apiFetch } from "./api";

export interface PlanClassRecord extends PlanClass {
  archived: boolean;
  revision: number;
  source: "seed" | "stored";
}

export interface PlanClassList { classes: PlanClassRecord[]; can_edit: boolean }
export interface PlanClassRevision { revision: number; updated_by: string; updated_at: string }

const seg = (id: string) => encodeURIComponent(id);

export function listPlanClasses(): Promise<PlanClassList> {
  return apiFetch<PlanClassList>("/platform/plan-classes");
}

/** Thrown by savePlanClass when the server rejects the class (400 plan_class_invalid). */
export class PlanClassInvalidError extends Error {
  constructor(public errors: string[]) {
    super(errors[0] ?? "The server rejected this plan class");
    this.name = "PlanClassInvalidError";
  }
}

/** Server-side validation errors from a failed save, or null when the error is something else. */
export function readInvalidErrors(error: unknown): string[] | null {
  if (error instanceof PlanClassInvalidError) return error.errors;
  if (error instanceof ApiRequestError && error.errorCode === "plan_class_invalid") {
    const list = (error.body as { errors?: unknown } | undefined)?.errors;
    if (Array.isArray(list)) return list.filter((e): e is string => typeof e === "string");
    return [error.message];
  }
  return null;
}

export async function savePlanClass(planClass: PlanClass): Promise<PlanClassRecord> {
  try {
    const res = await apiFetch<{ class: PlanClassRecord }>(`/platform/plan-classes/${seg(planClass.id)}`, { method: "PUT", body: JSON.stringify(planClass) });
    return res.class;
  } catch (error) {
    const errors = readInvalidErrors(error);
    if (errors) throw new PlanClassInvalidError(errors);
    throw error;
  }
}

export async function setPlanClassArchived(classId: string, archived: boolean): Promise<void> {
  await apiFetch<unknown>(`/platform/plan-classes/${seg(classId)}/${archived ? "archive" : "unarchive"}`, { method: "POST" });
}

export async function listPlanClassRevisions(classId: string): Promise<PlanClassRevision[]> {
  const res = await apiFetch<{ revisions?: PlanClassRevision[] }>(`/platform/plan-classes/${seg(classId)}/revisions`);
  return res.revisions ?? [];
}
