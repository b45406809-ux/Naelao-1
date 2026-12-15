import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NaelaoBrand, NaelaoLoadingSplash } from "./NaelaoBrand";

describe("Naelao brand and shell loading splash", () => {
  it("uses the blue folded-cloud mark with the Naelao wordmark", () => {
    const markup = renderToStaticMarkup(<NaelaoBrand wordmark="Naelao" />);
    expect(markup).toContain('d="M30 80A17 17 0 0 1 26 48A20 20 0 0 1 58 34A18 18 0 0 1 82 54A15 15 0 0 1 72 80Z"');
    expect(markup).toContain('fill="#2F55E8"');
    expect(markup).toContain("Naelao");
  });

  it("shows only the blue cloud and wordmark visually while announcing loading", () => {
    const markup = renderToStaticMarkup(<NaelaoLoadingSplash />);
    expect(markup).toContain('class="naelao-loading-splash"');
    expect(markup).toContain('fill="#2F55E8"');
    expect(markup).toContain('class="naelao-brand-wordmark">Naelao</span>');
    expect(markup).not.toContain('naelao-loading-progress');
    expect(markup).not.toContain('role="progressbar"');
    expect(markup).toContain('class="naelao-sr-only" role="status" aria-live="polite">Loading Naelao</span>');
    expect(markup).not.toContain("Loading…");
  });
});
