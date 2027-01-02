/**
 * The Skill Library (spec §4, §10) — a queryable, versioned, metadata-rich R2 store.
 * It is the primary asset an agent accumulates over time.
 *
 * R2 layout (spec §10.1), scoped per space:
 *   spaces/{spaceId}/scripts/{name}/
 *     SCRIPT.md          ← current metadata (JSON source of truth, latest version)
 *     code.ts            ← current code (latest version)
 *     versions/
 *       v1.ts  v1.meta.json
 *       v2.ts  v2.meta.json   ← why/what changed
 *       ...
 *
 * Scripts are NEVER overwritten in place — every update creates a new version, preserving
 * the full history. SCRIPT.md and code.ts always reflect the latest version.
 */

import type { ScriptMetadata, StoredScript, PatchRecord } from "./types.js";
import { recordRecentOutcome } from "./skill-health.js";
import { MAX_SKILL_MANUAL_CHARS } from "./skill-markdown.js";

const MAX_SKILL_METADATA_BYTES = 512 * 1024;
const MAX_SKILL_CODE_BYTES = 1024 * 1024;

async function readSkillText(object: R2ObjectBody, maximumBytes: number, label: string): Promise<string> {
  if (!Number.isSafeInteger(object.size) || object.size < 0 || object.size > maximumBytes)
    throw new Error(`skill_${label}_too_large`);
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength !== object.size || bytes.byteLength > maximumBytes)
    throw new Error(`skill_${label}_size_mismatch`);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
}

/** Derive stability_score in [0,1] from health counters (spec §4 "Health"). */
export function computeStabilityScore(m: Pick<ScriptMetadata, "success_count" | "failure_count" | "patch_history">): number {
  const runs = m.success_count + m.failure_count;
  const successRate = runs === 0 ? 0.5 : m.success_count / runs; // unproven scripts start neutral
  // Each patch erodes confidence; failed patches erode more.
  const patchPenalty = m.patch_history.reduce(
    (acc, p) => acc + (p.patch_type === "failed_patch" ? 0.08 : 0.03),
    0
  );
  return Math.max(0, Math.min(1, successRate - patchPenalty));
}

/** Marks instructions the Space's owner or admins added themselves: the bot people talk to sees them too. */
export const SPACE_INSTRUCTIONS_TAG = "space-instructions";

export class SkillLibrary {
  /**
   * A library is scoped either to a space (`spaces/{id}/scripts/…`, the agent's own learned
   * skills) or to a template (`templates/{id}/scripts/…`, the SHARED library all spaces on that
   * template inherit from and promote proven skills back into — federated learning, A1.9).
   */
  constructor(
    private readonly bucket: R2Bucket,
    private readonly scopeId: string,
    private readonly scope: "space" | "template" = "space"
  ) {}

  /** Build a template-scoped (shared) library. */
  static forTemplate(bucket: R2Bucket, templateId: string): SkillLibrary {
    return new SkillLibrary(bucket, templateId, "template");
  }

  private root(): string {
    return this.scope === "template"
      ? `templates/${this.scopeId}/scripts`
      : `spaces/${this.scopeId}/scripts`;
  }

  private dir(name: string): string {
    return `${this.root()}/${name}`;
  }

  /** True when a name is safe to use as a path segment under the script directory. */
  private isUsableName(name: string): boolean {
    return /^[a-zA-Z0-9._-]{1,128}$/.test(name);
  }

  /** Reject names that could escape the script directory or collide with the layout. */
  private assertName(name: string): void {
    if (!this.isUsableName(name)) {
      throw new Error(`Invalid script name: ${JSON.stringify(name)}`);
    }
  }

  // NOTE: the two LOOKUPS below deliberately do NOT throw on an unusable name — they report
  // "no such script", because their caller is a model choosing a name, not code constructing a
  // path. A model that writes `"notifications prebuilt"` instead of `notifications.send` should
  // see a recoverable step failure it can correct on the next turn; throwing here escapes
  // ScriptToolSurface.run()'s per-step error handling entirely and kills the whole run. That
  // was fatal on the unattended proactive path, where nobody is watching to retry (the job just
  // records consecutive_failures and goes quiet). Path safety is unaffected: an unusable name
  // never reaches the bucket. Every WRITE path still calls assertName() and still throws, since
  // there a bad name is a bug or an attack, not a typo.
  async exists(name: string): Promise<boolean> {
    if (!this.isUsableName(name)) return false;
    const head = await this.bucket.head(`${this.dir(name)}/SCRIPT.md`);
    return head !== null;
  }

  async read(name: string): Promise<StoredScript | null> {
    if (!this.isUsableName(name)) return null;
    const [metaObj, codeObj] = await Promise.all([
      this.bucket.get(`${this.dir(name)}/SCRIPT.md`),
      this.bucket.get(`${this.dir(name)}/code.ts`),
    ]);
    if (!metaObj) return null;
    const metadata = JSON.parse(await readSkillText(metaObj, MAX_SKILL_METADATA_BYTES, "metadata")) as ScriptMetadata;
    const result: StoredScript = { metadata };
    if (codeObj) result.code = await readSkillText(codeObj, MAX_SKILL_CODE_BYTES, "code");
    return result;
  }

  async readMetadata(name: string): Promise<ScriptMetadata | null> {
    if (!this.isUsableName(name)) return null;
    const object = await this.bucket.get(`${this.dir(name)}/SCRIPT.md`);
    return object ? JSON.parse(await readSkillText(object, MAX_SKILL_METADATA_BYTES, "metadata")) as ScriptMetadata : null;
  }

  /**
   * Create a new script (version 1). Throws if it already exists — use update() to revise.
   */
  async create(input: {
    name: string;
    code?: string;
    metadata: Partial<ScriptMetadata> & Pick<ScriptMetadata, "description" | "domain" | "requires_tier">;
  }, asOwner = false): Promise<ScriptMetadata> {
    this.assertName(input.name);
    if (input.metadata.role_target !== undefined && !["PLANNER_ORCHESTRATION", "WORKER_EXECUTION"].includes(input.metadata.role_target)) {
      throw new Error("invalid_skill_role_target");
    }
    if (input.metadata.manual_markdown !== undefined && (typeof input.metadata.manual_markdown !== "string" || input.metadata.manual_markdown.length > MAX_SKILL_MANUAL_CHARS || input.metadata.manual_markdown.includes("\u0000"))) {
      throw new Error("invalid_skill_manual_markdown");
    }
    if (await this.exists(input.name)) {
      throw new Error(`Script already exists: ${input.name}`);
    }
    const now = Date.now();
    const metadata: ScriptMetadata = {
      name: input.name,
      version: 1,
      domain: input.metadata.domain,
      description: input.metadata.description,
      role_target: input.metadata.role_target ?? "WORKER_EXECUTION",
      ...(input.metadata.manual_markdown !== undefined ? { manual_markdown: input.metadata.manual_markdown } : {}),
      ...(input.metadata.embedding_vector !== undefined
        ? { embedding_vector: input.metadata.embedding_vector }
        : {}),
      // Only the owner's own import may carry the tag: it decides what the safety check trusts.
      tags: (input.metadata.tags ?? []).filter(tag => asOwner || tag !== SPACE_INSTRUCTIONS_TAG),
      fingerprint_schema: input.metadata.fingerprint_schema ?? {},
      preconditions: input.metadata.preconditions ?? [],
      parameters: input.metadata.parameters ?? [],
      calls: input.metadata.calls ?? [],
      requires_tier: input.metadata.requires_tier,
      ...(input.metadata.runtime ? { runtime: input.metadata.runtime } : {}),
      ...(input.metadata.code_capabilities ? { code_capabilities: input.metadata.code_capabilities } : {}),
      ...(input.metadata.code_language ? { code_language: input.metadata.code_language } : {}),
      ...(input.metadata.required_credentials !== undefined
        ? { required_credentials: input.metadata.required_credentials }
        : {}),
      success_count: 0,
      failure_count: 0,
      patch_history: [
        {
          version: 1,
          created_at: now,
          patch_type: "initial",
          reason: "initial creation",
          success_count_at_patch: 0,
          failure_count_at_patch: 0,
        },
      ],
      stability_score: 0.5,
      origin: input.metadata.origin ?? "distilled",
      created_at: now,
      updated_at: now,
    };
    await this.persistVersion(input.name, metadata, input.code);
    return metadata;
  }

  /**
   * Apply a versioned update (new version N+1). Preserves the prior version under versions/.
   * `patch` may revise code and/or any metadata fields; `reason` is recorded in patch_history.
   */
  async update(
    name: string,
    patch: { code?: string; metadata?: Partial<ScriptMetadata> },
    reason: string,
    patchType: PatchRecord["patch_type"] = "minor_fix",
    asOwner = false
  ): Promise<ScriptMetadata> {
    this.assertName(name);
    const current = await this.read(name);
    if (!current) throw new Error(`Script not found: ${name}`);

    const prev = current.metadata;
    if (patch.metadata?.role_target !== undefined && !["PLANNER_ORCHESTRATION", "WORKER_EXECUTION"].includes(patch.metadata.role_target)) {
      throw new Error("invalid_skill_role_target");
    }
    if (patch.metadata?.manual_markdown !== undefined && (typeof patch.metadata.manual_markdown !== "string" || patch.metadata.manual_markdown.length > MAX_SKILL_MANUAL_CHARS || patch.metadata.manual_markdown.includes("\u0000"))) {
      throw new Error("invalid_skill_manual_markdown");
    }
    const now = Date.now();
    const nextVersion = prev.version + 1;

    const ownerWritten = prev.tags?.includes(SPACE_INSTRUCTIONS_TAG) ?? false;
    if (ownerWritten && !asOwner && (patch.code !== undefined || patch.metadata?.manual_markdown !== undefined || patch.metadata?.description !== undefined)) {
      throw new Error("owner_instructions_read_only");
    }
    const merged: ScriptMetadata = {
      ...prev,
      ...patch.metadata,
      tags: asOwner ? patch.metadata?.tags ?? prev.tags : ownerWritten ? prev.tags : (patch.metadata?.tags ?? prev.tags ?? []).filter(tag => tag !== SPACE_INSTRUCTIONS_TAG),
      name, // never let a patch rename
      version: nextVersion,
      updated_at: now,
      patch_history: [
        ...prev.patch_history,
        {
          version: nextVersion,
          created_at: now,
          patch_type: patchType,
          reason,
          fingerprint_before: (patch.metadata?.fingerprint_schema?.["fingerprint"] as string) ?? undefined,
          success_count_at_patch: prev.success_count,
          failure_count_at_patch: prev.failure_count,
        },
      ],
    };
    merged.stability_score = computeStabilityScore(merged);

    const newCode = patch.code ?? current.code;
    await this.persistVersion(name, merged, newCode);
    return merged;
  }

  /** Earlier wordings of a written skill, newest first, so an edit can be undone. */
  async manualHistory(name: string): Promise<Array<{ version: number; updated_at: number; description: string; body: string }>> {
    this.assertName(name);
    const current = await this.readMetadata(name);
    if (!current) return [];
    const versions = Array.from({ length: Math.min(current.version - 1, 20) }, (_, index) => current.version - 1 - index);
    const found = await Promise.all(versions.map(async (version) => {
      const object = await this.bucket.get(`${this.dir(name)}/versions/v${version}.meta.json`);
      if (!object) return null;
      const old = JSON.parse(await readSkillText(object, MAX_SKILL_METADATA_BYTES, "metadata")) as ScriptMetadata;
      return old.manual_markdown ? { version, updated_at: old.updated_at, description: old.description, body: old.manual_markdown } : null;
    }));
    return found.filter((entry) => entry !== null);
  }

  /** Roll the current pointer back to a prior version (spec §10.3 automatic rollback). */
  async rollback(name: string, toVersion: number): Promise<ScriptMetadata> {
    this.assertName(name);
    const [metaObj, codeObj] = await Promise.all([
      this.bucket.get(`${this.dir(name)}/versions/v${toVersion}.meta.json`),
      this.bucket.get(`${this.dir(name)}/versions/v${toVersion}.ts`),
    ]);
    if (!metaObj) throw new Error(`Version ${toVersion} of ${name} not found`);
    const metadata = JSON.parse(await readSkillText(metaObj, MAX_SKILL_METADATA_BYTES, "metadata")) as ScriptMetadata;
    const code = codeObj ? await readSkillText(codeObj, MAX_SKILL_CODE_BYTES, "code") : undefined;
    // Write the rolled-back content as the current pointer (history is preserved as-is).
    await Promise.all([
      this.bucket.put(`${this.dir(name)}/SCRIPT.md`, JSON.stringify(metadata, null, 2)),
      code !== undefined
        ? this.bucket.put(`${this.dir(name)}/code.ts`, code)
        : this.bucket.delete(`${this.dir(name)}/code.ts`),
    ]);
    return metadata;
  }

  async delete(name: string): Promise<void> {
    this.assertName(name);
    const prefix = `${this.dir(name)}/`;
    // R2 has no recursive delete — list and delete each object.
    let cursor: string | undefined;
    do {
      const listing = await this.bucket.list(cursor ? { prefix, cursor } : { prefix });
      if (listing.objects.length > 0) {
        await this.bucket.delete(listing.objects.map((o) => o.key));
      }
      cursor = listing.truncated ? listing.cursor : undefined;
    } while (cursor);
  }

  /** List all script names in this library (space- or template-scoped). */
  async list(): Promise<string[]> {
    const prefix = `${this.root()}/`;
    const names = new Set<string>();
    let cursor: string | undefined;
    do {
      const listing = await this.bucket.list(cursor ? { prefix, cursor } : { prefix });
      for (const o of listing.objects) {
        const rest = o.key.slice(prefix.length);
        const name = rest.split("/")[0];
        if (name) names.add(name);
      }
      cursor = listing.truncated ? listing.cursor : undefined;
    } while (cursor);
    return [...names];
  }

  /**
   * Record the outcome of a run, updating health counters + stability (no new version).
   *
   * `error` is what makes this a diagnosis rather than a tally: it lands in the bounded recent
   * window (skill-health.ts), which is what lets a later run see "this failed its last three
   * runs, and here is what it said" and repair the skill instead of re-running it.
   */
  async recordOutcome(name: string, success: boolean, error?: string): Promise<void> {
    const current = await this.readMetadata(name);
    if (!current) return;
    if (success) current.success_count += 1;
    else current.failure_count += 1;
    current.stability_score = computeStabilityScore(current);
    current.recent_outcomes = recordRecentOutcome(current.recent_outcomes, {
      ok: success,
      at: Date.now(),
      error,
    });
    current.updated_at = Date.now();
    await this.bucket.put(`${this.dir(name)}/SCRIPT.md`, JSON.stringify(current, null, 2));
  }

  /**
   * Import a script wholesale into this library (federated learning, A1.9): create it as v1 if
   * absent, else lay a new version on top. Used to promote a proven space skill up to the shared
   * template library, and to inherit shared template skills down into a new space. Provenance is
   * preserved via `origin` and a patch_history note.
   */
  async import(metadata: ScriptMetadata, code: string | undefined, reason: string): Promise<ScriptMetadata> {
    this.assertName(metadata.name);
    if (await this.exists(metadata.name)) {
      return this.update(metadata.name, { ...(code !== undefined ? { code } : {}), metadata }, reason, "re_derivation");
    }
    const now = Date.now();
    const meta: ScriptMetadata = {
      ...metadata,
      tags: (metadata.tags ?? []).filter(tag => tag !== SPACE_INSTRUCTIONS_TAG),
      version: 1,
      created_at: now,
      updated_at: now,
      patch_history: [
        { version: 1, created_at: now, patch_type: "initial", reason, success_count_at_patch: 0, failure_count_at_patch: 0 },
      ],
    };
    await this.persistVersion(meta.name, meta, code);
    return meta;
  }

  /** Write current pointers + archive the new version. */
  private async persistVersion(name: string, metadata: ScriptMetadata, code?: string): Promise<void> {
    const serializedMetadata = JSON.stringify(metadata, null, 2);
    if (new TextEncoder().encode(serializedMetadata).byteLength > MAX_SKILL_METADATA_BYTES
      || code !== undefined && new TextEncoder().encode(code).byteLength > MAX_SKILL_CODE_BYTES)
      throw new Error("skill_artifact_too_large");
    const dir = this.dir(name);
    const v = metadata.version;
    const writes: Promise<unknown>[] = [
      this.bucket.put(`${dir}/SCRIPT.md`, serializedMetadata),
      this.bucket.put(`${dir}/versions/v${v}.meta.json`, serializedMetadata),
    ];
    if (code !== undefined) {
      writes.push(this.bucket.put(`${dir}/code.ts`, code));
      writes.push(this.bucket.put(`${dir}/versions/v${v}.ts`, code));
    }
    await Promise.all(writes);
  }
}
