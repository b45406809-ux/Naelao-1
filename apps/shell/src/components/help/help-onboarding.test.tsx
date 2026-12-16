import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HelpIndex } from "./HelpIndex";
import { OnboardingChecklist } from "../onboarding/OnboardingChecklist";
import { DEFAULT_ONBOARDING_STEPS } from "@/lib/onboarding-checklist";

describe("HelpIndex (11.G4, 11.G15)", () => {
  it("renders a searchable input labelled from the catalog and every article", () => {
    const html = renderToStaticMarkup(<HelpIndex />);
    expect(html).toContain('type="search"');
    expect(html).toContain('placeholder="Search help"');
    expect(html).toContain("Plans and billing");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("10 help articles match");
  });

  it("uses the RTL direction and Arabic copy for the Arabic locale", () => {
    const html = renderToStaticMarkup(<HelpIndex locale="ar" />);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('placeholder="ابحث في المساعدة"');
  });

  it("links articles that have a route", () => {
    const html = renderToStaticMarkup(<HelpIndex />);
    expect(html).toContain('href="/plan"');
  });
});

describe("OnboardingChecklist (11.G3, 11.G15)", () => {
  it("shows progress, the optional marker and done state", () => {
    const steps = DEFAULT_ONBOARDING_STEPS.map((step) => ({ ...step, done: step.id === "create_bot" }));
    const html = renderToStaticMarkup(<OnboardingChecklist steps={steps} />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="50"');
    expect(html).toContain("1 of 2 steps done");
    expect(html).toContain('data-done="true"');
    expect(html).toContain("(optional)");
  });

  it("shows the completion message when the required steps are done", () => {
    const steps = DEFAULT_ONBOARDING_STEPS.map((step) => ({ ...step, done: !step.optional || step.id === "connect_channel" }));
    const html = renderToStaticMarkup(<OnboardingChecklist steps={steps} />);
    expect(html).toContain("All set. Your first bot is ready.");
  });
});
