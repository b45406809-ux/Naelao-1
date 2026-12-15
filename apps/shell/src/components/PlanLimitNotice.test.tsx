import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlanLimitNotice } from "./PlanLimitNotice";

describe("PlanLimitNotice", () => {
  it("renders nothing without violations", () => {
    expect(renderToStaticMarkup(<PlanLimitNotice violations={[]} planHref="/p/x/plan" />)).toBe("");
  });

  it("names the plan that unlocks the setting and links to /plan", () => {
    const html = renderToStaticMarkup(<PlanLimitNotice violations={[{ key: "voice", requested: true, allowed: false }]} upgradeTo="C" planHref="/p/x/plan" blocked />);
    expect(html).toContain("Voice calling needs Plan C");
    expect(html).toContain('href="/p/x/plan"');
    expect(html).toContain("Not saved");
  });

  it("falls back to a generic upgrade target and shows the allowed limit", () => {
    const html = renderToStaticMarkup(<PlanLimitNotice violations={[{ key: "projects", requested: 9, allowed: 5 }]} planHref="/plan" />);
    expect(html).toContain("needs a higher plan (your plan allows 5)");
    expect(html).toContain("Saved, but");
  });
});
