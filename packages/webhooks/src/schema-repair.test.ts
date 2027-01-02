import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { repairPayloadSchema } from "./schema-repair.js";
import { OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";

function chat(content: string): Response {
  return Response.json({ choices: [{ message: { role: "assistant", content } }] });
}

function envWith(fetchImpl: ReturnType<typeof vi.fn>) {
  return { OPENROUTER_API_KEY: "or-key", fetch: fetchImpl as unknown as typeof fetch };
}

describe("AI schema repair boundaries", () => {
  it("rejects model output that still fails the target schema", async () => {
    const run = vi.fn().mockResolvedValue(chat('{"customerId":17}'));
    await expect(
      repairPayloadSchema(
        { customer_id: "cus_1" },
        z.object({ customerId: z.string() }),
        envWith(run)
      )
    ).rejects.toMatchObject({ name: "ZodError" });
  });

  it("uses the shared provider routing for schema-repair inference", async () => {
    let requestBody: Record<string, unknown> | undefined;
    const run = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return chat('{"customerId":"fixed"}');
    });
    await expect(repairPayloadSchema({ customer_id: "cus_1" }, z.object({ customerId: z.string() }), envWith(run)))
      .resolves.toEqual({ customerId: "fixed" });
    expect(requestBody?.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, data_collection: "deny", zdr: true });
  });

  it("does not call the model for already-valid input", async () => {
    const run = vi.fn();
    await expect(
      repairPayloadSchema(
        { customerId: "cus_1" },
        z.object({ customerId: z.string() }),
        envWith(run)
      )
    ).resolves.toEqual({ customerId: "cus_1" });
    expect(run).not.toHaveBeenCalled();
  });

  it("skips repair without an OpenRouter key and surfaces the original validation error", async () => {
    const run = vi.fn();
    await expect(
      repairPayloadSchema(
        { customer_id: "cus_1" },
        z.object({ customerId: z.string() }),
        { fetch: run as unknown as typeof fetch }
      )
    ).rejects.toMatchObject({ name: "ZodError" });
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects malformed model JSON instead of returning it as repaired data", async () => {
    const run = vi.fn().mockResolvedValue(chat("not-json"));
    await expect(
      repairPayloadSchema(
        { customer_id: "cus_1" },
        z.object({ customerId: z.string() }),
        envWith(run)
      )
    ).rejects.toThrow();
  });

  it("caps input and output sizes before parsing or returning model data", async () => {
    const run = vi.fn().mockResolvedValue(
      chat(JSON.stringify({ customerId: "x".repeat(65_537) }))
    );
    const schema = z.object({ customerId: z.string().length(1) });
    await expect(
      repairPayloadSchema({ customer_id: "cus_1" }, schema, envWith(run))
    ).rejects.toThrow("schema_repair_output_too_large");
    await expect(
      repairPayloadSchema({ customer_id: "x".repeat(65_537) }, schema, envWith(run))
    ).rejects.toThrow("schema_repair_input_too_large");
    expect(run).toHaveBeenCalledOnce();
  });
});
