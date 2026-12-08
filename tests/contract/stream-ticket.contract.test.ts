import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "../../workers/router/src/index.js";
import { objectLiteralKeys, read, typeLiteralKeys } from "./helpers/repo";

// D-009: spaces minted a product end-user stream ticket whose KV value was the BARE tenant id, but
// `/internal/stream-tickets/consume` (called by the router's SSE auth) parses
// `{ tenant_id, security_generation }`, so every end-user chat stream returned 401. Producer and
// consumer live in one file but were written/tested separately; this pins the shared shape, and the
// router's side of the exchange (request fields it sends, response fields it reads).

const spaces = read("workers/spaces/src/index.ts");
const router = read("workers/router/src/index.ts");

const consumeAt = spaces.indexOf('app.post("/internal/stream-tickets/consume"');
const issueAt = spaces.indexOf('app.post("/internal/stream-tickets/issue"');
const sessionProducerAt = spaces.indexOf('stripped === "/sessions/stream-ticket"');
const sessionProducerEnd = spaces.indexOf("return c.json({ ticket, expires_in: 60 })", sessionProducerAt);
const sessionProducer = spaces.slice(sessionProducerAt, sessionProducerEnd);
const ticketScopeAt = spaces.indexOf("const ticketScopePromise =");
const ticketScopeEnd = spaces.indexOf("ticketScopePromise?.catch", ticketScopeAt);
const ticketScope = spaces.slice(ticketScopeAt, ticketScopeEnd);
const consume = spaces.slice(consumeAt, spaces.indexOf("\n});", consumeAt));

const consumerRequires = typeLiteralKeys(spaces, consumeAt + consume.indexOf("let ticketPayload:"));

describe("stream ticket value: producers write what /internal/stream-tickets/consume parses (D-009)", () => {
  it("scanner anchors exist", () => {
    expect(consumeAt).toBeGreaterThan(0);
    expect(issueAt).toBeGreaterThan(0);
    expect(sessionProducerAt).toBeGreaterThan(0);
    expect(consumerRequires.sort()).toEqual(["security_generation", "tenant_id"]);
  });

  it("POST /spaces/:id/sessions/stream-ticket stores every consumer-required field for product end users", () => {
    const productBranch = sessionProducer.slice(sessionProducer.indexOf('role === "product_end_user"'));
    const written = objectLiteralKeys(productBranch, productBranch.indexOf("JSON.stringify(") + "JSON.stringify(".length);
    expect(written.sort()).toEqual([...consumerRequires].sort());
  });

  it("POST /internal/stream-tickets/issue stores every consumer-required field", () => {
    const issue = spaces.slice(issueAt, consumeAt);
    const written = objectLiteralKeys(issue, issue.indexOf("JSON.stringify(") + "JSON.stringify(".length);
    expect(written.sort()).toEqual([...consumerRequires].sort());
  });

  it("tenant id has the same shape on both sides: the Product's resource tenant, never the caller's bare tenant id", () => {
    expect(sessionProducer).toMatch(/tenant_id:\s*scope\.resource_tenant_id/);
    expect(consume).toMatch(/scope\.resource_tenant_id\s*!==\s*ticketPayload\.tenant_id/);
    expect(consume).toMatch(/valid:\s*true,\s*tenant_id:\s*scope\.resource_tenant_id/);
  });

  it("security_generation comes from the same isActiveProductUser lookup the consumer re-checks", () => {
    expect(sessionProducer).toMatch(/security_generation:\s*generation/);
    expect(ticketScope).toMatch(/const generation\s*=\s*scope\s*\?\s*await isActiveProductUser\(/);
    expect(sessionProducer).toContain("const { scope, generation } = await ticketScopePromise;");
    expect(consume).toMatch(/securityGeneration\s*=[^;]*isActiveProductUser\(/);
    expect(consume).toMatch(/securityGeneration\s*!==\s*ticketPayload\.security_generation/);
  });

  it("the product end-user branch can no longer fall back to a bare tenant id", () => {
    const afterBranch = sessionProducer.slice(sessionProducer.indexOf('role === "product_end_user"'));
    expect(afterBranch).toMatch(/payload\s*=\s*JSON\.stringify/);
    // The bare default (`let payload: string = tenantId`) may only survive for non-product roles.
    expect(sessionProducer.indexOf("let payload")).toBeLessThan(sessionProducer.indexOf('role === "product_end_user"'));
  });

  it("the KV key both sides use is stream-ticket:<scopeId>:<userId>:<ticket>", () => {
    expect(sessionProducer).toMatch(/`stream-ticket:\$\{spaceId\}:\$\{userId\}:\$\{ticket\}`/);
    expect(consume).toMatch(/`stream-ticket:\$\{productId\}:\$\{endUserId\}:\$\{ticket\}`/);
  });
});

describe("router <-> spaces consume exchange", () => {
  const routerCallAt = router.indexOf("http://spaces/internal/stream-tickets/consume");
  const sent = objectLiteralKeys(router, router.indexOf("JSON.stringify(", routerCallAt) + "JSON.stringify(".length);
  const consumeReads = /const\s*\{([^}]*)\}\s*=\s*await c\.req\.json/.exec(consume)?.[1]?.split(",").map((s) => s.trim()).sort();

  it("router sends exactly the fields consume reads", () => {
    expect(consumeReads).toEqual([...sent].sort());
  });

  it("router reads { valid, tenant_id } and consume replies with both", () => {
    expect(router.slice(routerCallAt, routerCallAt + 900)).toMatch(/ticketRes\.json<\{ valid: boolean; tenant_id\?: string \}>/);
    expect(consume).toMatch(/return c\.json\(\{ valid: true, tenant_id:/);
  });
});

describe("router accepts product end-user sessions on the ticket mint path", () => {
  it("POST /spaces/:id/sessions/stream-ticket and the SSE stream path are on the end-user allowlist", () => {
    for (const path of ["/spaces/s1/sessions/stream-ticket", "/spaces/s1/sessions/sess/agent/runs/r1/stream"]) {
      expect(PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path)), path).toBe(true);
    }
  });
});
