import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProposalCard } from "./TemplateResourceProposals";

const card = (over: Record<string, unknown>) => renderToStaticMarkup(<ul><ProposalCard spaceId="s" session={{} as never} resources={[]} onDone={() => {}}
  proposal={{ id: "p1", requirementKey: "support inbox", resourceType: "mail_box", required: true, status: "proposed", grants: [], ...over } as never} /></ul>);

describe("a resource a template asks for", () => {
  it("cannot be skipped when required, and cannot be approved before a choice exists", () => {
    const required = card({});
    expect(required).toContain("support inbox");
    expect(required).toContain("required");
    expect(required).not.toContain('value="skip"');
    expect(required).toContain('disabled=""');
    expect(card({ required: false })).toContain('value="skip"');
  });

  it("only shows the status once decided", () => {
    const decided = card({ status: "skipped" });
    expect(decided).toContain("Status: skipped");
    expect(decided).not.toContain("<select");
  });
});
