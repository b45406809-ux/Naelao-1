import { describe, it, expect } from "vitest";
import {
  canOpenPublishDialog,
  publishFailureMessage,
  publishListFailureMessage,
  publishSuccessNotice,
  pickPublishSelection,
} from "./group-publish-flow";

// D22.W8: the group file publish flow decisions lifted out of Chat.tsx.

describe("canOpenPublishDialog", () => {
  it("needs a thread and the publish permission", () => {
    expect(canOpenPublishDialog({ threadId: "t1", canPublish: true })).toBe(true);
    expect(canOpenPublishDialog({ threadId: undefined, canPublish: true })).toBe(false);
    expect(canOpenPublishDialog({ threadId: "t1", canPublish: false })).toBe(false);
  });
});

describe("pickPublishSelection", () => {
  const candidates = [{ path: "a.md" }, { path: "b.md" }] as never;

  it("keeps the current selection while it is still a candidate", () => {
    expect(pickPublishSelection("b.md", candidates)).toBe("b.md");
  });

  it("falls back to the first candidate, or empty when there are none", () => {
    expect(pickPublishSelection("gone.md", candidates)).toBe("a.md");
    expect(pickPublishSelection("", [])).toBe("");
  });
});

describe("publish messages", () => {
  it("names the published path", () => {
    expect(publishSuccessNotice("docs/plan.md")).toBe("Published docs/plan.md to this group.");
  });

  it("uses the thrown message when there is one, else the publish fallback", () => {
    expect(publishFailureMessage(new Error("Quota hit"))).toBe("Quota hit");
    expect(publishFailureMessage("nope")).toBe("Could not publish this file. Refresh the preview and try again.");
  });

  it("uses the thrown message when loading fails, else the load fallback", () => {
    expect(publishListFailureMessage(new Error("Offline"))).toBe("Offline");
    expect(publishListFailureMessage(undefined)).toBe("Could not load files for this group.");
  });
});
