/** Narrow foreground fixture for an already-existing, owner-private scratchpad chat. */
import { traced } from "@naelao/tracing";
export interface PrivateChatFixtureRequest {
  fetcher: Fetcher;
  headers: HeadersInit;
  spaceId: string;
  ownerId: string;
  batchId: string;
  createdAt: string;
  cleanupOnly?: boolean;
}

export interface PrivateChatFixtureReceipt {
  batch: string;
  selected: boolean;
  insertedOrReconciled: number;
  deleted: number | null;
  emptyReplayDeleted: number | null;
  cleanupVerified: boolean;
  success: boolean;
  outcome: "complete" | "selection_ambiguous" | "seed_or_cleanup_unverified";
}

type ProjectRow = { id?: unknown; space_id?: unknown; status?: unknown; created_by?: unknown };
type ThreadRow = {
  id?: unknown; space_id?: unknown; project_id?: unknown; session_id?: unknown; created_by?: unknown;
  status?: unknown; thread_tier?: unknown; thread_kind?: unknown; client_encrypted?: unknown;
  system_internal?: unknown; group_project_ids?: unknown;
};

const safeId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value);

async function jsonObject(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.ok) return null;
  const value: unknown = await response.json().catch(() => null);
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function request(fetcher: Fetcher, path: string, method: "GET" | "POST", headers: HeadersInit, body?: Record<string, unknown>) {
  return traced(fetcher).fetch(new Request(`http://spaces-qa.internal${path}`, {
    method,
    headers: { ...Object.fromEntries(new Headers(headers)), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "manual",
  }));
}

async function findUniqueEligibleSession(fetcher: Fetcher, headers: HeadersInit, spaceId: string, ownerId: string) {
  const projectsResponse = await request(fetcher, `/spaces/${encodeURIComponent(spaceId)}/projects`, "GET", headers);
  const projects = await jsonObject(projectsResponse);
  if (!Array.isArray(projects?.data)) return { sessionId: null, ambiguous: false };
  const owned = (projects.data as ProjectRow[]).filter((row) => row.id && row.space_id === spaceId &&
    row.status === "active" && row.created_by === ownerId && safeId(String(row.id)));
  const matches: string[] = [];
  for (const project of owned) {
    const projectId = String(project.id);
    const path = `/spaces/${encodeURIComponent(spaceId)}/threads?project_id=${encodeURIComponent(projectId)}&bot_chat=true`;
    const response = await request(fetcher, path, "GET", headers);
    const listing = await jsonObject(response);
    if (!Array.isArray(listing?.data)) return { sessionId: null, ambiguous: false };
    for (const row of listing.data as ThreadRow[]) {
      if (row.space_id === spaceId && row.project_id === projectId && row.created_by === ownerId &&
          row.status === "active" && row.thread_kind === "primary" && row.thread_tier === "tier_4_scratchpad" &&
          row.client_encrypted === 0 && row.system_internal === 0 && row.group_project_ids === null &&
          typeof row.session_id === "string" && safeId(row.session_id)) matches.push(row.session_id);
    }
  }
  return matches.length === 1
    ? { sessionId: matches[0]!, ambiguous: false }
    : { sessionId: null, ambiguous: matches.length > 1 };
}

/**
 * Uses the existing product-owned project/thread listing routes to locate a unique eligible
 * owner chat. It never creates a Space, Bot, Project, thread, or session, and never reads messages.
 * Once a target is selected, every write/cleanup is scoped to that session and one known batch.
 */
export async function runPrivateChatSeedFixture(input: PrivateChatFixtureRequest): Promise<PrivateChatFixtureReceipt> {
  const emptyReceipt = (outcome: PrivateChatFixtureReceipt["outcome"]): PrivateChatFixtureReceipt => ({
    batch: input.batchId, selected: false, insertedOrReconciled: 0, deleted: null,
    emptyReplayDeleted: null, cleanupVerified: false, success: false, outcome,
  });
  if (!safeId(input.spaceId) || !safeId(input.ownerId) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.batchId) ||
      !Number.isFinite(Date.parse(input.createdAt)) || new Date(Date.parse(input.createdAt)).toISOString() !== input.createdAt ||
      Date.parse(input.createdAt) > Date.now()) return emptyReceipt("seed_or_cleanup_unverified");

  const target = await findUniqueEligibleSession(input.fetcher, input.headers, input.spaceId, input.ownerId);
  if (!target.sessionId) return emptyReceipt(target.ambiguous ? "selection_ambiguous" : "seed_or_cleanup_unverified");
  const sessionId = target.sessionId;
  let insertedOrReconciled = 0;
  let seedConfirmed = false;

  if (!input.cleanupOnly) {
    try {
      const seeded = await request(input.fetcher, "/internal/qa/seed/messages", "POST", input.headers, {
        space_id: input.spaceId,
        session_id: sessionId,
        owner_user_id: input.ownerId,
        seed_batch_id: input.batchId,
        messages: [{
          row_id: "inert",
          role: "user",
          content: "Synthetic W0 foreground fixture; inert test data.",
          created_at: input.createdAt,
        }],
      });
      const result = await jsonObject(seeded);
      seedConfirmed = result?.seed_batch_id === input.batchId && result.inserted_or_reconciled === 1 &&
        Array.isArray(result.messages) && result.messages.length === 1;
      if (seedConfirmed) insertedOrReconciled = 1;
    } catch {
      // A lost response may follow a successful insert. Continue only to exact-batch cleanup.
    }
  }

  let deleted: number | null = null;
  let emptyReplayDeleted: number | null = null;
  try {
    const cleaned = await request(input.fetcher, "/internal/qa/unseed", "POST", input.headers, {
      space_id: input.spaceId,
      session_id: sessionId,
      owner_user_id: input.ownerId,
      seed_batch_id: input.batchId,
    });
    const cleanup = await jsonObject(cleaned);
    if (cleanup?.seed_batch_id === input.batchId && Number.isSafeInteger(cleanup.deleted)) {
      deleted = cleanup.deleted as number;
      const replay = await request(input.fetcher, "/internal/qa/unseed", "POST", input.headers, {
        space_id: input.spaceId,
        session_id: sessionId,
        owner_user_id: input.ownerId,
        seed_batch_id: input.batchId,
      });
      const empty = await jsonObject(replay);
      if (empty?.seed_batch_id === input.batchId && empty.deleted === 0) emptyReplayDeleted = 0;
    }
  } catch {
    // Never retry a seed after uncertain cleanup. The known batch remains available for an explicit cleanup run.
  }

  const cleanupVerified = deleted !== null && emptyReplayDeleted === 0 &&
    (input.cleanupOnly ? deleted === 0 || deleted === 1 : seedConfirmed ? deleted === 1 : deleted === 0 || deleted === 1);
  return {
    batch: input.batchId,
    selected: true,
    insertedOrReconciled,
    deleted,
    emptyReplayDeleted,
    cleanupVerified,
    success: input.cleanupOnly ? cleanupVerified : seedConfirmed && deleted === 1 && emptyReplayDeleted === 0,
    outcome: cleanupVerified && (input.cleanupOnly || seedConfirmed) ? "complete" : "seed_or_cleanup_unverified",
  };
}
