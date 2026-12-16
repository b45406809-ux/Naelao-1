import { describe, expect, it } from "vitest";
import { CHAT_KINDS, chatKindForLegacyThread, isChatKind, type LegacyThreadShape } from "../../packages/types/src/chat-kind";

// D04.W3 / A-D04-M1.1-1/2: ChatKind is owner | group | customer, and the legacy mapping matches
// migration 190 (threads.chat_kind) row for row, including its CASE order.
type Row = LegacyThreadShape & { id: string; expected: string | null };
const shapes: Row[] = [
  { id: "s01", threadKind: "primary", threadTier: "tier_4_scratchpad", createdBy: "alice", systemInternal: false, groupProjectIds: null, humanAuthors: ["alice"], expected: "owner" },
  { id: "s02", threadKind: "primary", threadTier: "tier_1_team", createdBy: null, systemInternal: false, groupProjectIds: null, humanAuthors: [], expected: "group" },
  { id: "s03", threadKind: "primary", threadTier: "tier_2_task", createdBy: "alice", systemInternal: false, groupProjectIds: null, humanAuthors: ["alice"], expected: "owner" },
  { id: "s04", threadKind: "primary", threadTier: "tier_2_task", createdBy: "alice", systemInternal: false, groupProjectIds: null, humanAuthors: ["alice", "bob"], expected: "group" },
  { id: "s05", threadKind: "primary", threadTier: "tier_2_task", createdBy: null, systemInternal: false, groupProjectIds: null, humanAuthors: [], expected: "group" },
  { id: "s06", threadKind: "primary", threadTier: "tier_2_task", createdBy: "alice", systemInternal: false, groupProjectIds: ["p1", "p2"], humanAuthors: ["alice"], expected: "group" },
  { id: "s07", threadKind: "channel", threadTier: "tier_3_consult", createdBy: null, systemInternal: false, groupProjectIds: null, humanAuthors: [], expected: "customer" },
  { id: "s08", threadKind: "channel", threadTier: "tier_3_consult", createdBy: null, systemInternal: true, groupProjectIds: null, humanAuthors: [], expected: "customer" },
  { id: "s09", threadKind: "sub_agent", threadTier: "tier_3_consult", createdBy: null, systemInternal: true, groupProjectIds: null, humanAuthors: [], expected: null },
  { id: "s10", threadKind: "primary", threadTier: "tier_3_consult", createdBy: "alice", systemInternal: true, groupProjectIds: null, humanAuthors: [], expected: null },
  { id: "s11", threadKind: "primary", threadTier: "tier_4_scratchpad", createdBy: "alice", systemInternal: true, groupProjectIds: null, humanAuthors: ["alice"], expected: null },
  { id: "s12", threadKind: "primary", threadTier: "tier_2_task", createdBy: "alice", systemInternal: false, groupProjectIds: null, humanAuthors: [], expected: "owner" },
];

describe("ChatKind (D04.W3)", () => {
  it("has exactly the three chat kinds from decision 3", () => {
    expect([...CHAT_KINDS]).toEqual(["owner", "group", "customer"]);
    expect(isChatKind("owner")).toBe(true);
    expect(isChatKind("private")).toBe(false);
    expect(isChatKind("internal")).toBe(false);
    expect(isChatKind(undefined)).toBe(false);
  });

  it.each(shapes)("maps legacy shape $id like threads.chat_kind migration 190", ({ id: _id, expected, ...shape }) => {
    expect(chatKindForLegacyThread(shape)).toBe(expected);
  });
});
