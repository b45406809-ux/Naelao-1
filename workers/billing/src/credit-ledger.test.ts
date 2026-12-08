import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";

const SECRET = "credit-ledger-test-secret";
const MIGRATION = readFileSync(join(__dirname, "../../../infra/migrations/0335_credit_ledger.sql"), "utf8");

function makeDb() { return createFakeD1([MIGRATION]); }

async function request(db: ReturnType<typeof makeDb>, method: "GET" | "POST", path: string, body?: unknown, token = true) {
  const env = { PLATFORM_DB: db, PLATFORM_SECRET: SECRET };
  const headers = new Headers({ "x-naelao-tenant-id": "org-a" });
  if (body !== undefined) headers.set("content-type", "application/json");
  if (token) headers.set("x-naelao-internal-token", await mintInternalToken(SECRET, "org-a"));
  const response = await billing.fetch(new Request(`http://billing${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env as never, { waitUntil() {} } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("credit ledger internal API", () => {
  it("writes idempotently, returns the snapshot balance, and refuses overdraft", async () => {
    const db = makeDb();
    const entry = { id: "grant-1", payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "grant", delta_credits: 10, idempotency_key: "grant:event-1" };
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry)).toMatchObject({ status: 201, body: { inserted: true, balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry)).toMatchObject({ status: 200, body: { inserted: false, deduplicated: true, balanceCredits: 10 } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...entry, delta_credits: 11 })).toMatchObject({ status: 409, body: { error_code: "credit_ledger_idempotency_conflict" } });
    expect(await request(db, "POST", "/internal/credits/ledger/entries", { ...entry, id: "debit-1", entry_type: "debit", delta_credits: -11, idempotency_key: "debit:1" }))
      .toMatchObject({ status: 402, body: { error_code: "credit_balance_insufficient" } });
    expect(await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance"))
      .toMatchObject({ status: 200, body: { balance_credits: 10 } });
  });

  it("requires the internal HMAC before reading or writing a balance", async () => {
    const db = makeDb();
    const entry = { id: "grant-1", payer_kind: "space_wallet", payer_id: "owner-a", entry_type: "grant", delta_credits: 10, idempotency_key: "grant:event-1" };
    expect(await request(db, "POST", "/internal/credits/ledger/entries", entry, false)).toMatchObject({ status: 403 });
    expect(await request(db, "GET", "/internal/credits/ledger/space_wallet/owner-a/balance", undefined, false)).toMatchObject({ status: 403 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()).toEqual({ n: 0 });
  });
});
