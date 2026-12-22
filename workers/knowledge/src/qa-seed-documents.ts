// W0.3 (master spec 4.4): staging-only bulk Knowledge seeding. Every write goes through the product's own
// `POST /spaces/:spaceId/kb/documents` handler (validation, sanitizing, idempotency claim, ingestion
// dispatch), and cleanup goes through `DELETE /spaces/:spaceId/kb/documents/:docId` (the durable deletion
// ledger). This module only admits the QA request, names the batch, and replays rows into those routes.
import { isQaLabTenant, mintInternalToken, readBoundedRequestText, verifyQaSeedRequest, signInternalRequest } from "@naelao/http";

export interface QaKnowledgeSeedEnv {
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
  QA_SEED_ENABLED?: string;
  QA_SEED_SECRET?: string;
}

/** Runs a request through the worker's own router (the product handlers and their middleware). */
export type ProductDispatch = (request: Request) => Promise<Response>;

const BATCH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ROW = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SPACE = /^[A-Za-z0-9._:-]{1,160}$/;
export const QA_KB_MAX_ROWS = 100;
export const QA_KB_MAX_ROW_BYTES = 64 * 1024;

/** Batch marker kept in the title so cleanup can find exactly this batch's documents. */
export function qaKnowledgeTitle(batchId: string, title: string): string {
  return `[qa:${batchId}] ${title}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stable product idempotency key per tenant, Space, batch and row: a replay reconciles, never duplicates. */
export async function qaKnowledgeIdempotencyKey(tenantId: string, spaceId: string, batchId: string, rowId: string) {
  return `qa${(await sha256Hex(`${tenantId}:${spaceId}:${batchId}:${rowId}`)).slice(0, 62)}`;
}

async function admit(request: Request, env: QaKnowledgeSeedEnv, spaceId: unknown): Promise<string | null> {
  const tenantId = request.headers.get("x-naelao-tenant-id") ?? "";
  if (typeof spaceId !== "string" || !SPACE.test(spaceId)) return null;
  if (!await verifyQaSeedRequest(request, tenantId, { environment: env.ENVIRONMENT, enabled: env.QA_SEED_ENABLED,
    secret: env.QA_SEED_SECRET, platformSecret: env.PLATFORM_SECRET })) return null;
  if (!await isQaLabTenant(env.PLATFORM_DB, tenantId)) return null;
  const space = await env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id=? AND tenant_id=? AND status='active'")
    .bind(spaceId, tenantId).first();
  return space ? tenantId : null;
}

async function productRequest(env: QaKnowledgeSeedEnv, tenantId: string, method: string, path: string, body?: unknown) {
  return await signInternalRequest(new Request(`https://knowledge-worker${path}`, {
    method,
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env.PLATFORM_SECRET);
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

export async function qaSeedKnowledgeDocuments(request: Request, env: QaKnowledgeSeedEnv, dispatch: ProductDispatch): Promise<Response> {
  let body: { space_id?: unknown; seed_batch_id?: unknown; rows?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(request, QA_KB_MAX_ROWS * QA_KB_MAX_ROW_BYTES + 64 * 1024)) as typeof body; }
  catch { return json({ error_code: "invalid_qa_seed_batch" }, 400); }
  if (typeof body.seed_batch_id !== "string" || !BATCH.test(body.seed_batch_id)
    || !Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > QA_KB_MAX_ROWS) {
    return json({ error_code: "invalid_qa_seed_batch" }, 400);
  }
  const tenantId = await admit(request, env, body.space_id);
  if (!tenantId) return json({ error_code: "not_found" }, 404);
  const spaceId = body.space_id as string, batchId = body.seed_batch_id;
  const rows = body.rows as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.row_id !== "string" || !ROW.test(row.row_id) || seen.has(row.row_id)
      || typeof row.title !== "string" || !row.title.trim() || row.title.length > 400
      || typeof row.content !== "string" || !row.content.trim()
      || new TextEncoder().encode(row.content).byteLength > QA_KB_MAX_ROW_BYTES) {
      return json({ error_code: "invalid_qa_seed_row" }, 400);
    }
    seen.add(row.row_id);
  }
  let inserted = 0, reconciled = 0;
  const documents: Array<{ row_id: string; document_id: string; status: string }> = [];
  for (const row of rows) {
    const title = qaKnowledgeTitle(batchId, row.title as string);
    const prior = await env.PLATFORM_DB.prepare("SELECT id FROM kb_documents WHERE tenant_id=? AND space_id=? AND title=? AND project_id IS NULL")
      .bind(tenantId, spaceId, title).first<{ id: string }>();
    const response = await dispatch(await productRequest(env, tenantId, "POST", `/spaces/${encodeURIComponent(spaceId)}/kb/documents`, {
      title, content: row.content, content_type: "text",
      idempotency_key: await qaKnowledgeIdempotencyKey(tenantId, spaceId, batchId, row.row_id as string),
    }));
    if (response.status !== 200 && response.status !== 201 && response.status !== 202) {
      // Stop at the first refusal: earlier rows stay and are removed by the batch unseed.
      const failure = await response.json().catch(() => ({})) as { error_code?: string };
      return json({ error_code: "qa_seed_product_write_refused", row_id: row.row_id, status: response.status,
        product_error_code: failure.error_code ?? null, seed_batch_id: batchId, inserted, reconciled }, 409);
    }
    const document = await response.json() as { id?: string; status?: string };
    if (typeof document.id !== "string") return json({ error_code: "qa_seed_product_response_invalid", row_id: row.row_id }, 502);
    if (prior?.id === document.id) reconciled += 1; else inserted += 1;
    documents.push({ row_id: row.row_id as string, document_id: document.id, status: document.status ?? "processing" });
  }
  return json({ seed_batch_id: batchId, inserted, reconciled, documents });
}

export async function qaUnseedKnowledgeDocuments(request: Request, env: QaKnowledgeSeedEnv, dispatch: ProductDispatch): Promise<Response> {
  let body: { space_id?: unknown; seed_batch_id?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(request, 16 * 1024)) as typeof body; }
  catch { return json({ error_code: "invalid_qa_seed_batch" }, 400); }
  if (typeof body.seed_batch_id !== "string" || !BATCH.test(body.seed_batch_id)) return json({ error_code: "invalid_qa_seed_batch" }, 400);
  const tenantId = await admit(request, env, body.space_id);
  if (!tenantId) return json({ error_code: "not_found" }, 404);
  const spaceId = body.space_id as string;
  const marker = qaKnowledgeTitle(body.seed_batch_id, "");
  // Exact prefix match (substr, not LIKE): batch ids may contain `_`, a LIKE wildcard.
  const found = await env.PLATFORM_DB.prepare(`SELECT id FROM kb_documents WHERE tenant_id=? AND space_id=?
    AND substr(title,1,?)=? AND status!='deleting' LIMIT ?`)
    .bind(tenantId, spaceId, marker.length, marker, QA_KB_MAX_ROWS * 10).all<{ id: string }>();
  let deleted = 0, pending = 0;
  for (const { id } of found.results ?? []) {
    const response = await dispatch(await productRequest(env, tenantId, "DELETE",
      `/spaces/${encodeURIComponent(spaceId)}/kb/documents/${encodeURIComponent(id)}`));
    if (response.status === 204) deleted += 1;
    else if (response.status === 202) pending += 1;
    else return json({ error_code: "qa_unseed_product_delete_refused", document_id: id, status: response.status,
      seed_batch_id: body.seed_batch_id, deleted, pending }, 409);
  }
  return json({ seed_batch_id: body.seed_batch_id, deleted, pending });
}
