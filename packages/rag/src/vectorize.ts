export type KnowledgeRole = "owner" | "admin" | "editor" | "member" | "viewer";

export const SPACE_WIDE_PROJECT_ID = "_space";

export interface PermissionedVectorFilter {
  spaceId: string;
  tenantId?: string;
  projectId?: string;
  role: KnowledgeRole;
  roleMask: number;
  userId: string;
  topK?: number;
}

type QueryableVectorIndex = Pick<VectorizeIndex, "query">;

/** Numerically safe cosine similarity used by intent de-duplication callers. */
export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[]
): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftMagnitude += a * a;
    rightMagnitude += b * b;
  }
  const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
  return denominator === 0 ? 0 : Math.max(-1, Math.min(1, dot / denominator));
}

/**
 * Query Vectorize with the complete ACL in its metadata filter. No result is ever ranked before
 * tenant, space, project and sovereign-user permission checks have been applied by the index.
 */
export async function searchPermissionedKnowledge(
  vectorize: QueryableVectorIndex,
  queryEmbedding: number[],
  options: PermissionedVectorFilter
): Promise<VectorizeMatches> {
  const validRoles: KnowledgeRole[] = [
    "owner",
    "admin",
    "editor",
    "member",
    "viewer",
  ];
  if (
    !options.spaceId ||
    !options.userId ||
    !validRoles.includes(options.role) ||
    !Number.isSafeInteger(options.roleMask) ||
    options.roleMask < 0 ||
    !Array.isArray(queryEmbedding) ||
    queryEmbedding.length === 0 ||
    !queryEmbedding.every(Number.isFinite) ||
    (options.topK !== undefined &&
      (!Number.isSafeInteger(options.topK) || options.topK < 1))
  ) {
    throw new Error("Complete knowledge clearance is required");
  }
  // Vectorize filters are a plain AND of fields: it rejects $or and $and. So "public, or my role, or me" is
  // one query per way of being allowed, each still carrying tenant, space and project, merged by score.
  const scope = {
    space_id: { $eq: options.spaceId },
    ...(options.tenantId ? { tenant_id: { $eq: options.tenantId } } : {}),
    project_id: options.projectId ? { $in: [options.projectId, SPACE_WIDE_PROJECT_ID] } : { $eq: SPACE_WIDE_PROJECT_ID },
  };
  const topK = Math.max(1, Math.min(options.topK ?? 10, 100));
  const found = await Promise.all([
    { visibility: { $eq: "public" } },
    { allowed_roles: { $in: [options.role] } },
    { allowed_user_ids: { $in: [options.userId] } },
  ].map((allowed) => vectorize.query(queryEmbedding, {
    topK,
    filter: { ...scope, ...allowed } as VectorizeVectorMetadataFilter,
    returnMetadata: "indexed",
  })));
  const matches = [...new Map(found.flatMap((result) => result.matches ?? []).map((match) => [match.id, match])).values()]
    .sort((a, b) => b.score - a.score).slice(0, topK);
  return { matches, count: matches.length };
}
