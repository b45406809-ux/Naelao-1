import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./request";

const fetcher = vi.fn();
vi.mock("./api/core", () => ({ apiFetch: (...args: unknown[]) => fetcher(...args) }));
const { startPlanCheckout, startCustomerCheckout, openBillingPortal, openCustomerPortal } = await import("./api/billing");

const session = { sessionToken: "t", endUserId: "u" };
const off = (code: string) => new ApiError("no", 503, code);
beforeEach(() => fetcher.mockReset());

describe("paying", () => {
  it("returns the provider's page, only over https", async () => {
    fetcher.mockResolvedValueOnce({ checkout_url: "https://store.example/c" });
    expect(await startPlanCheckout(session, "growth", "https://app.example/plan")).toBe("https://store.example/c");
    expect(fetcher.mock.calls[0]![0]).toBe("/v1/billing/checkout");
    fetcher.mockResolvedValueOnce({ checkout_url: "javascript:alert(1)" });
    await expect(startCustomerCheckout("s", session, "growth", "https://app.example/plan")).rejects.toThrow();
  });
  it("says payments are off instead of failing", async () => {
    for (const [code, call] of [
      ["checkout_provider_unavailable", () => startPlanCheckout(session, "growth", "https://a.example")],
      ["customer_billing_unavailable", () => startCustomerCheckout("s", session, "business", "https://a.example")],
      ["billing_unavailable", () => openBillingPortal(session)],
      ["customer_billing_unavailable", () => openCustomerPortal("s", session)],
    ] as const) {
      fetcher.mockRejectedValueOnce(off(code));
      expect(await call()).toBeNull();
    }
    fetcher.mockRejectedValueOnce(new ApiError("broken", 500, "internal"));
    await expect(openBillingPortal(session)).rejects.toThrow("broken");
  });
});
