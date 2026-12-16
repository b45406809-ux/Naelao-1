import { describe, expect, it } from "vitest";
import { factVisibleInChat, memoryWriteDecision, recallableVisibilities, type MemoryChatKind, type MemoryViewer, type MemoryVisibility } from "./memory-visibility.js";

// D05.M1.2.d truth table: 3 chat kinds x 3 visibilities x 3 viewer roles = 27 cases.
// Viewers: the bot owner in an owner chat, a Space member or guest, and the customer contact `c1`.
const chats: MemoryChatKind[] = ["owner", "group", "customer"];
const visibilities: MemoryVisibility[] = ["bot", "owner_only", "contact:c1"];
const viewers: Array<{ name: string; viewer: MemoryViewer }> = [
  { name: "owner", viewer: { kind: "owner" } },
  { name: "member", viewer: { kind: "member" } },
  { name: "contact c1", viewer: { kind: "contact", contactId: "c1" } },
];

// Expected allow for each (visibility, chat, viewer). Only `bot` memory crosses into every chat.
function expectedAllow(visibility: MemoryVisibility, chat: MemoryChatKind, viewer: string): boolean {
  if (visibility === "bot") return true;
  if (visibility === "owner_only") return chat === "owner" && viewer === "owner";
  return chat === "customer" && viewer === "contact c1";
}

describe("D05.M1.2.d visibility truth table (27 cases)", () => {
  for (const visibility of visibilities) {
    for (const chat of chats) {
      for (const { name, viewer } of viewers) {
        it(`${visibility} fact, ${chat} chat, ${name}: ${expectedAllow(visibility, chat, name) ? "allowed" : "denied"}`, () => {
          expect(factVisibleInChat(chat, visibility, viewer)).toBe(expectedAllow(visibility, chat, name));
        });
      }
    }
  }
});

describe("D05.M1.2.a/b isolation", () => {
  it("an owner-taught bot fact reaches a customer chat (T0-1)", () => {
    expect(factVisibleInChat("customer", "bot", { kind: "contact", contactId: "c2" })).toBe(true);
  });

  it("contact facts are isolated: contact c2 never recalls contact c1's fact, in any chat (T0-1, T0-2)", () => {
    for (const chat of chats) {
      expect(factVisibleInChat(chat, "contact:c1", { kind: "contact", contactId: "c2" })).toBe(false);
    }
    expect(recallableVisibilities("customer", { kind: "contact", contactId: "c2" })).toEqual(["bot", "contact:c2"]);
  });

  it("a null chat kind (no thread) recalls bot memory only", () => {
    expect(recallableVisibilities(null, { kind: "owner" })).toEqual(["bot"]);
  });

  it("recallableVisibilities agrees with factVisibleInChat over the whole table", () => {
    for (const chat of chats) {
      for (const { viewer } of viewers) {
        const allowed = recallableVisibilities(chat, viewer);
        for (const visibility of ["bot", "owner_only", "contact:c1", "contact:c2"] as MemoryVisibility[]) {
          expect(allowed.includes(visibility)).toBe(factVisibleInChat(chat, visibility, viewer));
        }
      }
    }
  });
});

describe("D05.M1.2.a-c write decision", () => {
  const base = { speakerIsBotOwner: false, speakerCanManage: false, markedPrivate: false, contactId: null, hasSpeaker: true };
  it.each([
    ["owner teaches in owner chat", { ...base, chatKind: "owner" as const, speakerIsBotOwner: true }, { action: "write", visibility: "bot" }],
    ["owner marks private in owner chat", { ...base, chatKind: "owner" as const, speakerIsBotOwner: true, markedPrivate: true }, { action: "write", visibility: "owner_only" }],
    ["non-owner in an owner chat", { ...base, chatKind: "owner" as const }, { action: "suggest" }],
    ["customer with a contact id", { ...base, chatKind: "customer" as const, contactId: "c1" }, { action: "write", visibility: "contact:c1" }],
    ["customer without a contact id", { ...base, chatKind: "customer" as const }, { action: "suggest" }],
    ["host owner in a group", { ...base, chatKind: "group" as const, speakerCanManage: true }, { action: "write", visibility: "bot" }],
    ["guest in a group", { ...base, chatKind: "group" as const }, { action: "suggest" }],
    ["unknown chat kind, manager", { ...base, chatKind: null, speakerCanManage: true }, { action: "write", visibility: "bot" }],
    ["system write with no speaker", { ...base, chatKind: null, hasSpeaker: false }, { action: "write", visibility: "bot" }],
  ])("%s", (_name, input, expected) => {
    expect(memoryWriteDecision(input)).toEqual(expected);
  });
});
