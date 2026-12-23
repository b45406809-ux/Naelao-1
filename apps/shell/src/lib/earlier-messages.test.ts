import { afterEach, describe, expect, it, vi } from "vitest";
import { getEarlierMessages } from "./api/chats";

// D04.M2.2: older history is read by cursor, not lost past the first page.
afterEach(() => vi.unstubAllGlobals());
describe("earlier chat messages", () => {
  it("asks for the page before the oldest message shown", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [{ id: "m1" }] }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getEarlierMessages("s", "sess", "m 2", { sessionToken: "t", endUserId: "u" })).toEqual([{ id: "m1" }]);
    expect(String(fetchMock.mock.calls[0]![0 as never])).toContain("/v1/spaces/s/sessions/sess/messages?limit=200&before_id=m%202");
  });
});
