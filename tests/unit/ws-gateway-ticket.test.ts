import { describe, expect, it } from "vitest";
import { signWsTicket, verifyWsTicket } from "../../workers/ws-gateway/src/ws-ticket.js";

const SECRET = "synthetic-platform-secret";
const NOW = 1_800_000_000;
const SCOPE = { tenantId: "tenant-a", spaceId: "space-a", userId: "user-a" };

describe("D14-01 ws-gateway requires a platform-signed ticket on upgrade", () => {
  it("accepts a ticket signed for the same tenant, Space and user before it expires", async () => {
    const ticket = await signWsTicket(SECRET, SCOPE, NOW + 60);
    expect(await verifyWsTicket(SECRET, ticket, SCOPE, NOW)).toBe(true);
  });

  it("refuses a missing ticket (a forged tenant header alone is not enough)", async () => {
    expect(await verifyWsTicket(SECRET, "", SCOPE, NOW)).toBe(false);
  });

  it("refuses a ticket issued for a different tenant (forged-tenant upgrade)", async () => {
    const ticket = await signWsTicket(SECRET, SCOPE, NOW + 60);
    expect(await verifyWsTicket(SECRET, ticket, { ...SCOPE, tenantId: "tenant-victim" }, NOW)).toBe(false);
  });

  it("refuses a ticket reused for a different Space or user", async () => {
    const ticket = await signWsTicket(SECRET, SCOPE, NOW + 60);
    expect(await verifyWsTicket(SECRET, ticket, { ...SCOPE, spaceId: "space-b" }, NOW)).toBe(false);
    expect(await verifyWsTicket(SECRET, ticket, { ...SCOPE, userId: "user-b" }, NOW)).toBe(false);
  });

  it("refuses an expired ticket", async () => {
    const ticket = await signWsTicket(SECRET, SCOPE, NOW - 1);
    expect(await verifyWsTicket(SECRET, ticket, SCOPE, NOW)).toBe(false);
  });

  it("refuses a ticket signed with a different secret or a tampered signature", async () => {
    const ticket = await signWsTicket("another-secret", SCOPE, NOW + 60);
    expect(await verifyWsTicket(SECRET, ticket, SCOPE, NOW)).toBe(false);
    const good = await signWsTicket(SECRET, SCOPE, NOW + 60);
    const tampered = good.slice(0, -1) + (good.endsWith("0") ? "1" : "0");
    expect(await verifyWsTicket(SECRET, tampered, SCOPE, NOW)).toBe(false);
  });
});
