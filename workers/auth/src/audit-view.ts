// 11.G12 unified audit view for owners and admins. One tenant-scoped, newest-first timeline over the
// audit_log table, filtered to the owner-facing categories: membership, permissions, approvals, jobs and
// billing. Category membership is defined once as substrings of event_type, and the SQL filter uses the
// same substrings, so the JavaScript classifier and the query cannot disagree.

export const AUDIT_VIEW_CATEGORIES = ["membership", "permissions", "approvals", "jobs", "billing"] as const;
export type AuditViewCategory = (typeof AUDIT_VIEW_CATEGORIES)[number];

const CATEGORY_TERMS: Record<AuditViewCategory, readonly string[]> = {
  membership: ["member", "invite"],
  permissions: ["permission", "role", "grant"],
  approvals: ["approval", "approve"],
  jobs: ["job", "schedul"],
  billing: ["billing", "invoice", "subscription", "payment", "credit", "charge", "refund"],
};

// Checked in this order, so an event that names two categories lands in the first one.
const CLASSIFICATION_ORDER: readonly AuditViewCategory[] = ["membership", "permissions", "approvals", "jobs", "billing"];

/** The owner-facing category of an event type, or null when the event is not shown in the unified view. */
export function auditCategoryFor(eventType: string): AuditViewCategory | null {
  const lower = eventType.toLowerCase();
  for (const category of CLASSIFICATION_ORDER) {
    if (CATEGORY_TERMS[category].some(term => lower.includes(term))) return category;
  }
  return null;
}

/** Owners and admins see the unified audit. Members and anyone else do not. */
export function canViewUnifiedAudit(role: string): boolean {
  return role === "owner" || role === "admin";
}

export interface UnifiedAuditQueryInput {
  tenantId: string;
  categories?: readonly AuditViewCategory[];
  limit: number;
  cursor?: { createdAt: string; id: string } | null;
}

export interface UnifiedAuditQuery {
  sql: string;
  params: unknown[];
}

const MAX_PAGE = 500;

export function buildUnifiedAuditQuery(input: UnifiedAuditQueryInput): UnifiedAuditQuery {
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > MAX_PAGE) {
    throw new RangeError("audit_page_size_invalid");
  }
  const selected = input.categories ?? AUDIT_VIEW_CATEGORIES;
  if (selected.length === 0 || !selected.every(c => (AUDIT_VIEW_CATEGORIES as readonly string[]).includes(c))) {
    throw new RangeError("audit_category_invalid");
  }
  const terms = AUDIT_VIEW_CATEGORIES
    .filter(c => selected.includes(c))
    .flatMap(c => CATEGORY_TERMS[c]);
  const params: unknown[] = [input.tenantId];
  const typeFilter = terms.map(term => {
    params.push(`%${term}%`);
    return "event_type LIKE ?";
  }).join(" OR ");
  let cursorClause = "";
  if (input.cursor) {
    cursorClause = "AND (created_at < ? OR (created_at = ? AND id < ?))";
    params.push(input.cursor.createdAt, input.cursor.createdAt, input.cursor.id);
  }
  params.push(input.limit);
  const sql = `SELECT id, tenant_id, actor_id, actor_type, event_type, resource_type, resource_id, event_data, created_at
    FROM audit_log
    WHERE tenant_id = ? AND (${typeFilter}) ${cursorClause}
    ORDER BY created_at DESC, id DESC
    LIMIT ?`;
  return { sql, params };
}
