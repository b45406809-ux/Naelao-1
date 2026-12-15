import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

describe("SpaceDO direct request body limit", () => {
  it("rejects a streamed body over 8 MiB before initializing DO storage", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, {} as never);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        if (cancelled) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = await space.fetch(
      new Request("http://space/internal/domain-glossary", {
        method: "POST",
        body,
        // Intentionally omit Content-Length to exercise the streaming check.
        duplex: "half",
      } as RequestInit)
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error_code: "request_body_too_large",
    });
    expect(
      storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type='table'")
        .toArray()
    ).toHaveLength(0);
  });

  it("logs request IDs for caught errors without changing the response body", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, {} as never);
    (space as unknown as { ensureInit(): void }).ensureInit();
    (space as unknown as { listDomainGlossary: () => Response }).listDomainGlossary = () => { throw new Error("forced test error"); };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await space.fetch(new Request("http://space/internal/domain-glossary?space_id=space-a", {
      headers: { "x-request-id": "space-do-req-1" },
    }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error_code: "internal_error", message: "Error: forced test error" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({
      event: "space_do_error", request_id: "space-do-req-1", error: "Error: forced test error",
    }));
    log.mockRestore();
  });
});
