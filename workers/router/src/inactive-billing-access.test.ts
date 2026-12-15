import { describe, expect, it } from "vitest";
import { isInactiveBillingRouteAllowed } from "./inactive-billing-access.js";

describe("inactive builder billing route allowlist", () => {
  it.each([
    ["GET", "/v1/billing/subscription"],
    ["POST", "/v1/billing/checkout"],
    ["POST", "/v1/billing/portal"],
    ["GET", "/v1/billing/dunning-notifications"],
    ["GET", "/v1/billing/notification-deliveries"],
  ])("allows %s %s", (method, path) => expect(isInactiveBillingRouteAllowed(method, path)).toBe(true));

  it.each([
    ["GET", "/v1/builder/products"],
    ["PUT", "/v1/billing/checkout"],
    ["DELETE", "/v1/billing/portal"],
    ["GET", "/v1/billing/usage"],
    ["GET", "/v1/auth/revoke"],
  ])("denies %s %s", (method, path) => expect(isInactiveBillingRouteAllowed(method, path)).toBe(false));
});
