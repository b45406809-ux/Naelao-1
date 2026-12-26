import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SubagentStudio } from "./SubagentStudio";

describe("worker editor", () => {
  it("shows a tool above the creator's clearance but keeps it off", () => {
    const html = renderToStaticMarkup(<SubagentStudio creatorClaims={{ roleRank: 1, allowedTools: ["search"], knowledgeBaseIds: [] } as never}
      tools={[{ id: "search", label: "Search", minimumRoleRank: 0 }, { id: "payments", label: "Payments", minimumRoleRank: 3 }]} knowledgeBases={[]} onCompile={() => {}} />);
    expect(html.match(/disabled=""/g)).toHaveLength(1);
    expect(html).toContain("Requires elevated clearance");
  });
});
