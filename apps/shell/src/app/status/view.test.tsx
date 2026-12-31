import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { StatusView } from "./view";
import { IncidentNotice, openIncidents } from "../../ui/shell/IncidentBanner";

const incident = { id: "inc-1", title: "Slow replies", severity: "minor", state: "identified", components: ["chat"], started_at: "2026-12-31T10:00:00.000Z", resolved_at: null, updates: [{ state: "identified", message: "We know why.", created_at: "2026-12-31T10:05:00.000Z" }] };
const status = { generated_at: "2026-12-31T10:06:00.000Z", overall: "degraded" as const, components: [{ id: "chat", name: "Chat", status: "degraded" as const, uptime_pct: 99.5, days: [] }], incidents: [incident] };

describe("status page", () => {
  it("shows each component, its uptime and the incident", () => {
    const html = renderToStaticMarkup(<StatusView data={status} />);
    for (const text of ["Chat", "Degraded", "99.5% uptime", "Slow replies", "We know why."]) expect(html).toContain(text);
  });

  it("does not claim all clear when it has no data", () => {
    expect(renderToStaticMarkup(<StatusView data={null} failed />)).toContain("Status is not available");
  });
});

describe("incident banner", () => {
  it("shows open incidents only, with a link to the page", () => {
    expect(openIncidents({ incidents: [{ ...incident, state: "resolved" }] })).toEqual([]);
    const html = renderToStaticMarkup(<IncidentNotice incident={incident} onHide={() => undefined} />);
    expect(html).toContain("Slow replies");
    expect(html).toContain('href="/status"');
  });
});

describe("status address", () => {
  it("is not rewritten into the product", async () => {
    process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG = "naelao";
    const { middleware } = await import("../../middleware");
    expect(middleware(new NextRequest("https://shell.test/status")).headers.get("x-middleware-rewrite")).toBeNull();
    delete process.env.NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG;
  });
});
