import { describe, expect, it, vi } from "vitest";
import { apiFetch } from "./core";
import { getPartnerAccount, listPartnerLinks } from "./partner-clients";

vi.mock("./core", () => ({ apiFetch: vi.fn(async () => ({ account: null, partners: [] })) }));

describe("partner API client", () => {
  it("calls the versioned gateway routes (a path without /v1 answers 404)", async () => {
    const session = {} as Parameters<typeof listPartnerLinks>[1];
    await listPartnerLinks("space 1", session);
    await getPartnerAccount("space 1", session);
    expect(vi.mocked(apiFetch).mock.calls.map((call) => call[0])).toEqual(["/v1/spaces/space%201/partner-links", "/v1/spaces/space%201/partner-account"]);
  });
});
