import { DEFAULT_EMBED_MODEL, embedBatch, type EmbedClient } from "@naelao/rag";
import { acquireKnowledgeDocumentMutationLease, releaseKnowledgeDocumentMutationLease, renewKnowledgeDocumentMutationLease } from "./document-deletion.js";

const DOCUMENTS_PER_RUN = 10;
/** Vectorize returns at most 20 vectors by id in one call. */
const BATCH = 20;

/**
 * Vectors made by different models cannot be compared, so documents indexed with an earlier model are re-embedded
 * in place, a few per scheduled run, from their stored text. Ids, access metadata and citations stay the same; until
 * a document's turn comes, word search still finds it.
 */
export async function refreshKnowledgeEmbeddings(
  db: D1Database, index: Pick<VectorizeIndex, "getByIds" | "upsert">, client: EmbedClient,
): Promise<{ refreshed: number; failed: number }> {
  // Random order, so documents that keep failing never hold up the rest.
  const { results } = await db.prepare(`SELECT id, tenant_id, space_id FROM kb_documents
    WHERE status='indexed' AND (embedding_model IS NULL OR embedding_model<>?) ORDER BY RANDOM() LIMIT ?`)
    .bind(DEFAULT_EMBED_MODEL, DOCUMENTS_PER_RUN).all<{ id: string; tenant_id: string; space_id: string }>();
  let refreshed = 0, failed = 0;
  for (const document of results) {
    const lease = await acquireKnowledgeDocumentMutationLease(db, { documentId: document.id, tenantId: document.tenant_id, spaceId: document.space_id });
    if (!lease) continue; // being edited or deleted: the next run looks again
    try {
      const chunks = (await db.prepare("SELECT id, content FROM kb_chunks WHERE document_id=? AND tenant_id=? AND deleted_at IS NULL ORDER BY chunk_index")
        .bind(document.id, document.tenant_id).all<{ id: string; content: string }>()).results;
      for (let start = 0; start < chunks.length; start += BATCH) {
        const batch = chunks.slice(start, start + BATCH);
        const stored = new Map((await index.getByIds(batch.map((chunk) => chunk.id))).map((vector) => [vector.id, vector]));
        // A chunk without a stored vector has no access metadata to keep, so none is invented for it.
        const known = batch.filter((chunk) => stored.get(chunk.id)?.metadata);
        if (!known.length) continue;
        const embedded = await embedBatch(client, known.map((chunk) => chunk.content));
        if (!await renewKnowledgeDocumentMutationLease(db, document.id, lease)) throw new Error("document_changed");
        await index.upsert(known.map((chunk, i) => ({ id: chunk.id, values: embedded[i]!.embedding, metadata: stored.get(chunk.id)!.metadata! })));
      }
      await db.prepare("UPDATE kb_documents SET embedding_model=? WHERE id=? AND tenant_id=? AND status='indexed'").bind(DEFAULT_EMBED_MODEL, document.id, document.tenant_id).run();
      refreshed++;
    } catch (error) {
      failed++;
      console.warn(JSON.stringify({ event: "knowledge.embedding_refresh_failed", document_id: document.id, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
    } finally {
      await releaseKnowledgeDocumentMutationLease(db, document.id, lease);
    }
  }
  return { refreshed, failed };
}
