import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SpaceSharedExtensionApp, SpaceSharedExtensionCatalogEntry } from "@/lib/api";
import { CatalogExtensionTile, InstalledExtensionTile } from "./ExtensionsDiscover";

(globalThis as { React?: typeof React }).React = React;

const app = (over: Partial<SpaceSharedExtensionApp>) => renderToStaticMarkup(<InstalledExtensionTile onOpen={() => {}} onManage={() => {}}
  app={{ extension_id: "ext_voice", name: "Voice", runtime_primitive: "gadget", status: "active", ...over } as SpaceSharedExtensionApp} />);
const entry = (over: Partial<SpaceSharedExtensionCatalogEntry>, state: { busy?: boolean; installing?: boolean; reviewing?: boolean } = {}) =>
  renderToStaticMarkup(<CatalogExtensionTile onStart={() => {}} busy={false} installing={false} reviewing={false} {...state}
    entry={{ id: "ext_board", name: "Board", ...over } as SpaceSharedExtensionCatalogEntry} />);

describe("D17.8.9 extension tiles", () => {
  it("opens an extension only while it is on and its publisher is trusted", () => {
    expect(app({})).toContain('aria-label="Open Voice"');
    expect(app({ status: "disabled" })).toContain('aria-label="Manage Voice"');
    const blocked = app({ publisher_trusted: false });
    expect(blocked).toContain("Blocked by publisher trust");
    expect(blocked).not.toContain('aria-label="Open Voice"');
  });

  it("asks for a review of a signed release and installs a first-party one", () => {
    expect(entry({ version: "1.2.0" })).toContain('aria-label="Review Board"');
    expect(entry({ version: "1.2.0" }, { reviewing: true })).toContain("Verifying…");
    expect(entry({})).toContain('aria-label="Install Board"');
    expect(entry({}, { busy: true, installing: true })).toContain('disabled=""');
  });
});
