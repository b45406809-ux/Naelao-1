// Optional lead for a department (in-SpaceDO subspace). Departments live in the parent Space's
// SpaceDO registry; the lead is a Space-level fact kept in D1 (`space_department_leads`), set via
// PATCH /spaces/:spaceId/sub-spaces/:subId { lead_end_user_id } and returned by the list route.
// The lead must be a current, unsuspended member of the parent Space. A lead who later leaves or
// is suspended is dropped from reads rather than shown as a stale name.

export type LeadPatch = { kind: "none" } | { kind: "set"; leadEndUserId: string | null } | { kind: "invalid" };

/** Reads `lead_end_user_id` from a PATCH body: absent → none, null/"" → clear, id → set. */
export function parseLeadPatch(body: Record<string, unknown> | null): LeadPatch {
  if (!body || !("lead_end_user_id" in body)) return { kind: "none" };
  const value = body.lead_end_user_id;
  if (value === null || value === "") return { kind: "set", leadEndUserId: null };
  if (typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9._:@-]+$/.test(value)) return { kind: "set", leadEndUserId: value };
  return { kind: "invalid" };
}

export async function isActiveSpaceMember(db: D1Database, tenantId: string, spaceId: string, endUserId: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL"
  ).bind(spaceId, tenantId, endUserId).first<{ ok: number }>();
  return row?.ok === 1;
}

export type SetLeadResult = { ok: true } | { ok: false; status: 400 | 404; error_code: string };

export async function setDepartmentLead(db: D1Database, input: {
  tenantId: string; spaceId: string; departmentId: string; leadEndUserId: string | null; actorId: string; departmentExists: boolean;
}): Promise<SetLeadResult> {
  if (!input.departmentExists || input.departmentId === input.spaceId) return { ok: false, status: 404, error_code: "department_not_found" };
  const now = new Date().toISOString();
  if (input.leadEndUserId === null) {
    await db.batch([
      db.prepare("DELETE FROM space_department_leads WHERE space_id=? AND tenant_id=? AND department_id=?")
        .bind(input.spaceId, input.tenantId, input.departmentId),
      auditStatement(db, input, now),
    ]);
    return { ok: true };
  }
  if (!await isActiveSpaceMember(db, input.tenantId, input.spaceId, input.leadEndUserId))
    return { ok: false, status: 400, error_code: "lead_must_be_member" };
  await db.batch([
    // The membership check is repeated inside the write so a concurrent removal cannot race it.
    db.prepare(
      `INSERT INTO space_department_leads (tenant_id,space_id,department_id,lead_end_user_id,updated_by,updated_at)
       SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL)
       ON CONFLICT(space_id,department_id) DO UPDATE SET lead_end_user_id=excluded.lead_end_user_id,
         updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE space_department_leads.tenant_id=excluded.tenant_id`
    ).bind(input.tenantId, input.spaceId, input.departmentId, input.leadEndUserId, input.actorId, now,
      input.spaceId, input.tenantId, input.leadEndUserId),
    auditStatement(db, input, now),
  ]);
  return { ok: true };
}

function auditStatement(db: D1Database, input: { tenantId: string; spaceId: string; departmentId: string; leadEndUserId: string | null; actorId: string }, now: string) {
  return db.prepare(
    `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
     VALUES (?,?,?,'user','space_department_lead_changed','space_department',?,?,?)`
  ).bind(crypto.randomUUID(), input.tenantId, input.actorId, `${input.spaceId}:${input.departmentId}`,
    JSON.stringify({ space_id: input.spaceId, department_id: input.departmentId, lead_end_user_id: input.leadEndUserId }), now);
}

/** Adds `lead_end_user_id` (or null) to each department row from the list route. */
export async function attachDepartmentLeads<T extends { id?: unknown }>(db: D1Database, tenantId: string, spaceId: string, rows: T[]): Promise<Array<T & { lead_end_user_id: string | null }>> {
  let leads = new Map<string, string>();
  try {
    const result = await db.prepare(
      `SELECT l.department_id,l.lead_end_user_id FROM space_department_leads l
         JOIN space_members m ON m.space_id=l.space_id AND m.tenant_id=l.tenant_id AND m.end_user_id=l.lead_end_user_id AND m.suspended_at IS NULL
        WHERE l.space_id=? AND l.tenant_id=?`
    ).bind(spaceId, tenantId).all<{ department_id: string; lead_end_user_id: string }>();
    leads = new Map((result.results ?? []).map((row) => [row.department_id, row.lead_end_user_id]));
  } catch {
    // Leads are advisory display data; a missing table (pre-migration) must not break the list.
  }
  return rows.map((row) => ({ ...row, lead_end_user_id: typeof row.id === "string" ? leads.get(row.id) ?? null : null }));
}
