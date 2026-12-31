import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import DocsPage from "./page";

vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }), headers: () => new Headers() }));

const render = (q?: string) => renderToStaticMarkup(<DocsPage {...(q ? { searchParams: { q } } : {})} />);

describe("public help pages", () => {
  it("shows every topic with its own address", () => { const html = render(); expect(html).toContain('id="first-bot"'); expect(html).toContain('id="keyboard"'); });
  it("searches without scripts", () => { const html = render("whatsapp"); expect(html).toContain('id="messaging"'); expect(html).not.toContain('id="keyboard"'); });
  it("says when nothing matches", () => expect(render("zebra")).toContain("Nothing about that here yet"));
});
