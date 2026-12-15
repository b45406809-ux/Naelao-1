import type { PendingApprovalWithSpace, RunPendingApproval } from "@/lib/api";

function parseOptions(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseQuestions(raw: string | null | undefined): Array<{ question: string; options?: string[] }> {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      if (typeof record.question !== "string" || !record.question.trim()) return [];
      const options = Array.isArray(record.options) ? record.options.filter((option: unknown): option is string => typeof option === "string") : [];
      return [{ question: record.question, ...(options.length ? { options } : {}) }];
    }).slice(0, 5);
  } catch {
    return [];
  }
}

/** Adapt the persisted approval-inbox record to the question card's in-chat contract. */
export function toRunPendingQuestion(approval: PendingApprovalWithSpace): RunPendingApproval {
  const questions = parseQuestions(approval.questions_json);
  const options = parseOptions(approval.options_json);
  return {
    approval_id: approval.id,
    question_id: approval.id,
    action_name: approval.tool_name || "AskUser",
    kind: "question",
    question: approval.question?.trim() || "Please provide the missing information.",
    ...(options.length ? { options } : {}),
    ...(questions.length ? { questions } : {}),
    expires_at: approval.expires_at,
  };
}
