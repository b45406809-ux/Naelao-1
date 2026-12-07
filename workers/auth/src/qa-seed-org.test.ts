import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import worker, { type AuthEnv } from "./index";

const tenantId = "tenant-qa";
const ownerId = "owner-qa";
const platformSecret = "platform-secret-test";
const qaSecret = "a-distinct-qa-seed-secret-for-tests";

function fakeDb(ownerMatches = true) {
  const statements: Array<{ sql: string; args: unknown[] }> = [];
  return {
    statements,
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              statements.push({ sql, args });
              return ownerMatches ? { id: tenantId } : null;
            },
            async run() {
              statements.push({ sql, args });
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database & { statements: Array<{ sql: string; args: unknown[] }> };
}

async function call(overrides: Partial<AuthEnv> = {}, headers: Record<string, string> = {}) {
  const db = fakeDb();
  const internalToken = await mintInternalToken(platformSecret, tenantId);
  const response = await worker.fetch(new Request("http://auth/internal/qa/seed-org", {
    method: "POST",
    headers: {
      "x-naelao-tenant-id": tenantId,
      "x-naelao-user-id": ownerId,
      "x-naelao-internal-token": internalToken,
      "x-naelao-qa-seed-secret": qaSecret,
      ...headers,
    },
  }), {
    ENVIRONMENT: "staging",
    QA_SEED_ENABLED: "true",
    QA_SEED_SECRET: qaSecret,
    JWT_SECRET: "jwt-secret",
    PLATFORM_SECRET: platformSecret,
    PLATFORM_DB: db,
    ...overrides,
  }, {} as ExecutionContext);
  return { response, db };
}

describe("staging QA lab org marker", () => {
  it("marks only the active tenant owned by the authenticated user", async () => {
    const { response, db } = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ qa_lab: true });
    expect(db.statements).toHaveLength(2);
    expect(db.statements[0]!.args).toEqual([tenantId, ownerId]);
    expect(db.statements[1]!.args).toEqual([tenantId, ownerId]);
    expect(db.statements[1]!.sql).toContain("SET qa_lab=1");
  });

  it("fails closed outside staging, when disabled, or with a wrong QA secret", async () => {
    const production = await call({ ENVIRONMENT: "production" });
    const disabled = await call({ QA_SEED_ENABLED: "false" });
    const wrongSecret = await call({}, { "x-naelao-qa-seed-secret": "wrong" });
    for (const result of [production, disabled, wrongSecret]) {
      expect(result.response.status).toBe(404);
      expect(result.db.statements).toHaveLength(0);
    }
  });

  it("requires a valid internal tenant token and refuses a non-owner", async () => {
    const invalidToken = await call({}, { "x-naelao-internal-token": "invalid" });
    expect(invalidToken.response.status).toBe(404);
    expect(invalidToken.db.statements).toHaveLength(0);

    const db = fakeDb(false);
    const token = await mintInternalToken(platformSecret, tenantId);
    const response = await worker.fetch(new Request("http://auth/internal/qa/seed-org", {
      method: "POST",
      headers: {
        "x-naelao-tenant-id": tenantId,
        "x-naelao-user-id": ownerId,
        "x-naelao-internal-token": token,
        "x-naelao-qa-seed-secret": qaSecret,
      },
    }), {
      ENVIRONMENT: "staging", QA_SEED_ENABLED: "true", QA_SEED_SECRET: qaSecret,
      JWT_SECRET: "jwt-secret", PLATFORM_SECRET: platformSecret, PLATFORM_DB: db,
    }, {} as ExecutionContext);
    expect(response.status).toBe(404);
    expect(db.statements).toHaveLength(1);
  });
});
