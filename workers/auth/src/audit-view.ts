// 11.G12 unified audit view for owners and admins. One tenant-scoped, newest-first timeline over the
// audit_log table, filtered to the owner-facing categories: membership, permissions, approvals, jobs and
// billing. Category membership is defined once as substrings of event_type, and the SQL filter uses the
// same substrings, so the JavaScript classifier and the query cannot disagree.

export const AUDIT_VIEW_CATEGORIES = ["membership", "permissions", "approvals", "jobs", "billing"] as const;
export type AuditViewCategory = (typeof AUDIT_VIEW_CATEGORIES)[number];

const CATEGORY_TERMS: Record<AuditViewCategory, readonly string[]> = {
  membership: ["member", "invite"],
  permissions: ["permission", "role", "grant", "ownership", "department_lead", "retention"],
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
  /** Narrows to one Space, and returns `created_at` as ISO 8601 UTC (writers store two formats). */
  spaceId?: string;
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
  let spaceClause = "";
  if (input.spaceId !== undefined) {
    // audit_log has no space column: a row belongs to a Space by its resource or its event data.
    spaceClause = "AND ((resource_type = 'space' AND resource_id = ?) OR CASE WHEN json_valid(event_data) THEN json_extract(event_data, '$.space_id') END = ?)";
    params.push(input.spaceId, input.spaceId);
  }
  let cursorClause = "";
  if (input.cursor) {
    cursorClause = "(created_at < ? OR (created_at = ? AND id < ?))";
    params.push(input.cursor.createdAt, input.cursor.createdAt, input.cursor.id);
  }
  params.push(input.limit);
  const columns = "id, tenant_id, actor_id, actor_type, event_type, resource_type, resource_id, event_data";
  if (input.spaceId === undefined) {
    const sql = `SELECT ${columns}, created_at
    FROM audit_log
    WHERE tenant_id = ? AND (${typeFilter}) ${cursorClause ? `AND ${cursorClause}` : ""}
    ORDER BY created_at DESC, id DESC
    LIMIT ?`;
    return { sql, params };
  }
  const sql = `SELECT * FROM (
      SELECT ${columns}, strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at
      FROM audit_log
      WHERE tenant_id = ? AND (${typeFilter}) ${spaceClause}
    )
    ${cursorClause ? `WHERE ${cursorClause}` : ""}
    ORDER BY created_at DESC, id DESC
    LIMIT ?`;
  return { sql, params };
}
