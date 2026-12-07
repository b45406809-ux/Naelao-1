import { describe, it, expect } from "vitest";
import { webSearch } from "../../workers/agents/src/script-engine/prebuilt/web-search.js";

describe("web-search operation surface", () => {
  it("does not expose the retired native-provider grounded_answer operation", () => {
    expect(webSearch.operations).not.toHaveProperty("grounded_answer");
    expect(Object.keys(webSearch.operations)).toEqual([
      "search",
      "fetch_page",
      "extract_content",
      "download_file",
    ]);
  });

  it("retains web search, page fetching, extraction, and file download", () => {
    for (const operation of ["search", "fetch_page", "extract_content", "download_file"]) {
      expect(webSearch.operations).toHaveProperty(operation);
    }
  });
});
