// Reusable test doubles: real-SQL D1 (sqlite-d1.ts), InMemoryKV, InMemoryQueue, test fixtures

// Real-SQL D1 double: see ./sqlite-d1.ts (InMemoryD1 was deleted; it ignored SQL and hid bugs).
export { createSqliteD1, SqliteD1Database, SqliteD1Statement, type SqliteD1Options } from "./sqlite-d1.js";

// ── InMemory KV mock ─────────────────────────────────────────────────────────

export class InMemoryKV {
  private store: Map<string, { value: string; expiresAt?: number }> = new Map();

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(
    key: string,
    value: string,
    options?: { expirationTtl?: number }
  ): Promise<void> {
    const expiresAt = options?.expirationTtl
      ? Date.now() + options.expirationTtl * 1000
      : undefined;
    const entry: { value: string; expiresAt?: number } = { value };
    if (expiresAt !== undefined) entry.expiresAt = expiresAt;
    this.store.set(key, entry);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  asKV(): KVNamespace {
    return this as unknown as KVNamespace;
  }
}

// ── InMemory Queue mock ──────────────────────────────────────────────────────

export class InMemoryQueue {
  readonly messages: unknown[] = [];

  async send(message: unknown): Promise<void> {
    this.messages.push(message);
  }

  asQueue(): Queue {
    return this as unknown as Queue;
  }
}

// ── Test fixtures ────────────────────────────────────────────────────────────

export function makeTenantId(): string {
  return `tenant_${crypto.randomUUID().slice(0, 8)}`;
}

export function makeSpaceId(): string {
  return `space_${crypto.randomUUID().slice(0, 8)}`;
}

export function makeSessionId(): string {
  return `session_${crypto.randomUUID().slice(0, 8)}`;
}

export function makeUserId(): string {
  return `user_${crypto.randomUUID().slice(0, 8)}`;
}
