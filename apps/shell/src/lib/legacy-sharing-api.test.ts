import { afterEach, expect, it, vi } from "vitest";
import {
  convertLegacyBotSharing,
  previewLegacyBotSharing,
  retireLegacyBotSharing,
} from "./api";

const session = { sessionToken: "session-token", endUserId: "space-admin" };

afterEach(() => vi.unstubAllGlobals());

it("reads an authenticated, metadata-only migration preview", async () => {
  const preview = {
    space_id: "space-a",
    candidate_projects: 2,
    ready_projects: 1,
    candidate_legacy_group_chats: 1,
    ready_legacy_group_chats: 1,
    issue_counts: { member_no_bot: 1 },
    conversion_records: 3,
    open_quarantine_records: 1,
    legacy_sharing_retired: false,
    legacy_sharing_retired_at: null,
  };
  const fetch = vi.fn(async () => Response.json(preview));
  vi.stubGlobal("fetch", fetch);
  await expect(previewLegacyBotSharing("space / a", session)).resolves.toEqual(
    preview
  );
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toContain(
    "/v1/spaces/space%20%2F%20a/bot-sharing-migration/preview"
  );
  expect(init.method).toBeUndefined();
  expect(new Headers(init.headers).get("authorization")).toBe(
    "Bearer session-token"
  );
});

it("sends a bounded conversion and explicit retirement confirmation", async () => {
  const fetch = vi.fn(async () =>
    Response.json({ processed: 1, converted: 1, quarantined: 0 })
  );
  vi.stubGlobal("fetch", fetch);
  await convertLegacyBotSharing("space-a", session, 7);
  const [, conversion] = fetch.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(JSON.parse(String(conversion.body))).toEqual({
    confirmation: "convert_legacy_sharing",
    limit: 7,
  });

  fetch.mockResolvedValueOnce(
    Response.json({
      retired: true,
      retired_by: "space-admin",
      retired_at: "now",
      idempotent: false,
    }) as never
  );
  await retireLegacyBotSharing("space-a", session);
  const [, retirement] = fetch.mock.calls[1] as unknown as [
    string,
    RequestInit,
  ];
  expect(retirement.method).toBe("POST");
  expect(JSON.parse(String(retirement.body))).toEqual({
    confirmation: "retire_legacy_sharing",
  });
});
