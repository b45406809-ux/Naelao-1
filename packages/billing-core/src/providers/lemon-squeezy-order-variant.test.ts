import { describe, expect, it } from "vitest";
import { LemonSqueezyProvider } from "./lemon-squeezy.js";

describe("Lemon Squeezy order webhooks", () => {
  it("reads the variant from first_order_item", async () => {
    const body = JSON.stringify({ meta: { event_name: "order_created" }, data: { id: "1", attributes: { first_order_item: { variant_id: 42 }, total: 500 } } });
    const event = new LemonSqueezyProvider({} as never).parseWebhookEvent(body);
    expect(event.variantOrPriceId).toBe("42");
  });
});
