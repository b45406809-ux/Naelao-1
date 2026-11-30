import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import notificationsWorker from "../../workers/notifications/src/index.js";
import { dispatchProductAuthEmailOutboxEntry, encryptProductAuthEmailPayload } from "../../workers/spaces/src/product-auth-email-outbox.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { objectLiteralKeys, read, typeLiteralKeys } from "./helpers/repo";

// D-014: the product-auth email outbox (spaces) passed a `products` id as `space_id` to
// notifications `/internal/notify`, which validates `space_id` against the `spaces` table, so every
// verification/reset mail was refused 403 space_inactive and retried forever. The consumer-side
// unit tests mocked the producer, and the producer-side tests mocked the consumer, so nothing
// compared them. Here the REAL producer talks to the REAL consumer through a service-binding shim.

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const mig = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");

const PRODUCER_FILES = {
  "spaces product-auth outbox": "workers/spaces/src/product-auth-email-outbox.ts",
  "auth builder-password-reset outbox": "workers/auth/src/builder-password-reset-outbox.ts",
} as const;
const consumerSrc = read("workers/notifications/src/index.ts");

afterEach(() => vi.unstubAllGlobals());

describe("notifications /internal/notify request fields (static, both sides)", () => {
  const start = consumerSrc.indexOf('app.post("/internal/notify"');
  const accepted = typeLiteralKeys(consumerSrc, start + consumerSrc.slice(start).indexOf("let body:"));

  it("the consumer declares the body type it reads (guards the extraction)", () => {
    expect(accepted).toEqual(expect.arrayContaining(["channel", "space_id", "to", "subject", "body", "notification_id"]));
  });

  for (const [label, file] of Object.entries(PRODUCER_FILES)) {
    const src = read(file);
    const at = src.indexOf("/internal/notify");
    const sent = objectLiteralKeys(src, src.indexOf("JSON.stringify(", at) + "JSON.stringify(".length);

    it(`${label}: every field it sends is a field /internal/notify reads`, () => {
      expect(sent.length).toBeGreaterThan(2);
      expect(sent.filter((key) => !accepted.includes(key))).toEqual([]);
    });

    it(`${label}: never sends a product/builder id as space_id`, () => {
      const decl = stripForValue(src, at);
      expect(decl).not.toMatch(/space_id\s*:\s*[^,\n]*product/i);
    });
  }
});

function stripForValue(src: string, at: number): string {
  const from = src.indexOf("JSON.stringify(", at);
  return src.slice(from, from + 900).replace(/\/\/[^\n]*/g, "");
}

describe("real spaces producer -> real notifications consumer (D-014)", () => {
  it("a product auth email for a product id that is not a `spaces` row is delivered, not refused 403 space_inactive", async () => {
    // Producer side DB (spaces worker): outbox + active token. NOTE: no `spaces` row for the product.
    const spacesDb = createFakeD1([
      `CREATE TABLE email_verification_tokens (id TEXT PRIMARY KEY, product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);`,
      `CREATE TABLE password_reset_tokens (id TEXT PRIMARY KEY, product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);`,
      `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, spacetype_id TEXT NOT NULL DEFAULT 'launchpad', status TEXT NOT NULL DEFAULT 'active', config_json TEXT, product_slug TEXT);`,
      `CREATE TABLE product_end_users (product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, email TEXT, display_name TEXT, password_hash TEXT, email_verified_at TEXT, phone_e164 TEXT, phone_verified_at TEXT, suspended_at TEXT, deleted_at TEXT, first_seen_at TEXT, last_seen_at TEXT, PRIMARY KEY (product_space_id, end_user_id));`,
      mig("0227_product_account_recovery_generation_and_email_outbox.sql"),
      mig("0231_product_auth_email_provider_receipt.sql"),
    ]);
    const secret = "contract-secret";
    const recipient = "new@example.com";
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(recipient)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    spacesDb.db.exec(`INSERT INTO email_verification_tokens (id, product_space_id, end_user_id, token_hash, expires_at) VALUES ('tok-1','product-1','user-1','h', datetime('now','+1 day'))`);
    spacesDb.db.prepare(`INSERT INTO product_auth_email_outbox (operation_id, tenant_id, product_space_id, end_user_id, token_id, message_kind, recipient_hash, encrypted_payload)
      VALUES ('op-1','tenant-1','product-1','user-1','tok-1','email_verification',?,?)`)
      .run(hash, await encryptProductAuthEmailPayload(secret, { token: "123456", recipient }));

    // Consumer side DB (notifications worker): active tenant, and `spaces` WITHOUT the product id.
    const notifyDb = createFakeD1([mig("0002_orgs.sql"), mig("0003_spaces.sql"), mig("0010_notifications.sql"), mig("0234_notification_delivery_outcomes.sql"), mig("0235_notification_delivery_channel_expansion.sql")]);
    notifyDb.db.exec(`INSERT INTO orgs (id, name, owner_id, status) VALUES ('tenant-1','Tenant','owner-1','active')`);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "email-1" }), { status: 200 })));
    const notifyEnv = { ENVIRONMENT: "test", RESEND_API_KEY: "k", RESEND_API_URL: "https://fake-resend.test", WEBHOOK_SIGNING_SECRET: "w", PLATFORM_DB: notifyDb };

    const bodies: Array<Record<string, unknown>> = [];
    const responses: Array<{ status: number; body: unknown }> = [];
    const NOTIFICATIONS_WORKER = {
      fetch: async (request: Request) => {
        bodies.push(await request.clone().json() as Record<string, unknown>);
        const res = await notificationsWorker.fetch(request, notifyEnv as never, execCtx);
        responses.push({ status: res.status, body: await res.clone().json() });
        return res;
      },
    } as unknown as Fetcher;

    const accepted = await dispatchProductAuthEmailOutboxEntry(spacesDb as never, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER }, "op-1");
    expect(bodies).toHaveLength(1);
    expect(responses).toEqual([{ status: 200, body: expect.objectContaining({ delivered: true }) }]);
    expect(bodies[0]).not.toHaveProperty("space_id");
    expect(spacesDb.db.prepare("SELECT status, last_error_code FROM product_auth_email_outbox WHERE operation_id='op-1'").get()).toEqual({ status: "accepted", last_error_code: null });
    expect(accepted).toBe(true);
  });
});
