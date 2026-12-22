import { describe, expect, it } from "vitest";
import { historyIsPartial, timelineRows, type WorkspaceHistoryPage, currentHash, restorable } from "./workspace-timeline";

const page: WorkspaceHistoryPage = {
  branch: "main",
  path: "src/app.ts",
  headRevision: 12,
  cursor: 12,
  hasMore: false,
  versions: [
    { revision: 9, updatedAt: "2026-12-15T10:00:00.000Z", sha256: "a".repeat(64), size: 2048, contentType: "text/plain", deleted: false },
    { revision: 11, updatedAt: "2026-12-15T11:30:00.000Z", deleted: true },
  ],
};

describe("workspace file timeline", () => {
  it("lists the newest revision first with its size or deletion", () => {
    const rows = timelineRows(page);
    expect(rows.map((row) => row.revision)).toEqual([11, 9]);
    expect(rows[0]).toMatchObject({ revision: 11, deleted: true, sizeLabel: "Deleted", isHead: false });
    expect(rows[1]).toMatchObject({ revision: 9, deleted: false, sizeLabel: "2 KB", isHead: false });
  });

  it("marks the head revision when the file changed in the head", () => {
    const rows = timelineRows({ ...page, versions: [{ revision: 12, updatedAt: "2026-12-16T00:00:00.000Z", sha256: "b".repeat(64), size: 10, deleted: false }] });
    expect(rows).toEqual([expect.objectContaining({ revision: 12, isHead: true, sizeLabel: "1 KB" })]);
  });

  it("reports truncated history so the UI can say it is partial", () => {
    expect(historyIsPartial({ ...page, history_truncated: true, resetRequired: true })).toBe(true);
    expect(historyIsPartial({ ...page, hasMore: true })).toBe(true);
    expect(historyIsPartial(page)).toBe(false);
  });
});

describe("restoring a version", () => {
  const page = { branch: "main", path: "a", headRevision: 3, cursor: 3, hasMore: false, versions: [
    { revision: 1, updatedAt: "", sha256: "old", deleted: false }, { revision: 2, updatedAt: "", sha256: "new", deleted: false },
  ] };
  it("offers only content that differs from the current file", () => {
    expect(currentHash(page)).toBe("new");
    expect(restorable(page, 1)).toBe(true);
    expect(restorable(page, 2)).toBe(false);
    expect(currentHash({ ...page, versions: [...page.versions, { revision: 3, updatedAt: "", deleted: true }] })).toBeNull();
  });
});
