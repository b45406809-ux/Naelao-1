import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SpaceSharedExtensionApp, SpaceSharedExtensionCatalogEntry, SpaceSharedExtensionImportReview, SpaceSharedExtensionInstallReview, SpaceSharedExtensionUpdateReview } from "@/lib/api";
import { CatalogExtensionTile, FolderAccessEditor, ImportReviewPanel, InstallReviewPanel, InstalledExtensionTile, confirmRemoval, UpdateReviewPanel } from "./ExtensionsDiscover";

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

const pkg = (over: object) => ({ extension_id: "ext_board", version: "1.0.0", manifest_sha256: "m", publisher_id: "p", publisher_key_id: "k", permissions: ["read"],
  capabilities: [], shared_filesystem: [], connections: [], dependencies: [], is_requested: true, installed_state: "install_required", installable: true, ...over });
const panel = (over: object) => renderToStaticMarkup(<InstallReviewPanel catalog={[]} installing={null} reviewing={null} entryId="ext_board" onReviewDependency={() => {}} onInstall={() => {}}
  review={{ version: "1.0.0", requested_package: pkg({}), dependency_packages: [], unavailable_dependencies: [], dependency_resolution: { resolved: true, dependencies: [] },
    ready_to_install: true, review_token: "t", review_expires_at: Date.now() + 60_000, ...over } as unknown as SpaceSharedExtensionInstallReview} />);

describe("D17.8.9 package review before install", () => {
  it("offers Install only for a ready review, and not once it has expired", () => {
    expect(panel({})).toMatch(/<button[^>]*>Install reviewed package/);
    expect(panel({})).toContain("Permissions: read.");
    expect(panel({ review_expires_at: Date.now() - 1 })).toMatch(/<button[^>]*disabled=""[^>]*>Install reviewed package/);
    const notReady = panel({ ready_to_install: false, review_token: undefined });
    expect(notReady).not.toContain("Install reviewed package");
    expect(notReady).toContain("then refresh this review");
  });

  it("says why a dependency blocks the install", () => {
    const html = panel({ ready_to_install: false, dependency_packages: [pkg({ extension_id: "ext_dep", is_requested: false, installed_state: "pin_conflict" })],
      unavailable_dependencies: [{ extension_id: "ext_gone", version: "2.0.0", manifest_sha256: "x", error: "not published" }] });
    expect(html).toContain("Remove or resolve the conflicting installation");
    expect(html).toContain("ext_gone@2.0.0: not published");
  });
});

const change = (added: string[] = []) => ({ added, removed: [], changed: [], current: [], candidate: [] });
const update = (review: object, status = "disabled", expires = Date.now() + 60_000) => renderToStaticMarkup(<UpdateReviewPanel applying={null} rollingBack={false} onApply={() => {}}
  installation={{ installation_id: "i", status }}
  review={{ current: { version: "1.0.0", manifest_sha256: "m1", artifact_sha256: "a1" }, candidate: { version: "1.1.0", publisher_id: "p", manifest_sha256: "m2", artifact_sha256: "a2" },
    permissions: change(["write"]), capabilities: change(), schema_changes: change(), shared_filesystem: change(), gadget_migrations: [], schema_migrations_retained: [], dependency_expansion: [],
    dependencies: { package: { status: "unchanged", candidate_pins: [] }, provider_connections: change() }, price_terms: { status: "none" },
    dependency_resolution: { candidate: { resolved: true, dependencies: [] } }, update_review_token: "t", update_review_expires_at: expires,
    review: { apply_supported: true, authority_expanded: true, explicit_owner_approval_required: true, active_work_count: 0, apply_block_reason: null, ...review } } as unknown as SpaceSharedExtensionUpdateReview} />);
const applyButton = /<button[^>]*>Apply selected release and keep paused/;
const disabledApply = /<button[^>]*disabled=""[^>]*>Apply selected release and keep paused/;

describe("D17.8.9 update review", () => {
  it("shows added permissions and applies only a paused installation with a current review", () => {
    const ready = update({});
    expect(ready).toContain("Permissions added: write");
    expect(ready).toContain("Owner approval is required");
    expect(ready).toMatch(applyButton);
    expect(ready).not.toMatch(disabledApply);
    expect(update({}, "active")).toMatch(disabledApply);
    expect(update({}, "disabled", Date.now() - 1)).toMatch(disabledApply);
  });

  it("offers no Apply when the host refuses the update, and says why", () => {
    const refused = update({ apply_supported: false, apply_block_reason: "publisher changed", active_work_count: 2 });
    expect(refused).not.toMatch(applyButton);
    expect(refused).toContain("Update is unavailable: publisher changed");
    expect(refused).toContain("2 admitted runtime operation(s)");
  });
});

const folders = (selected: Array<{ path: string; access: "READ" | "READ_WRITE" }>, onSave?: () => void) => renderToStaticMarkup(<FolderAccessEditor saving={false} onToggle={() => {}}
  requested={[{ path: "/shared/reports", access: "READ_WRITE" }]} selected={selected} {...(onSave ? { onSave } : {})} />);

describe("D17.8.9 folder access", () => {
  it("starts with nothing allowed and offers a level only once a folder is ticked", () => {
    const none = folders([]);
    expect(none).toContain("No access");
    expect(none).not.toContain('checked=""');
    expect(none).not.toContain("Access level for");
    const allowed = folders([{ path: "/shared/reports", access: "READ" }], () => {});
    expect(allowed).toContain('checked=""');
    expect(allowed).toContain("Access level for /shared/reports");
    expect(allowed).toContain("Save access");
  });
});

describe("D17.8.9 import review", () => {
  const review = (expires: number) => renderToStaticMarkup(<ImportReviewPanel importing={false} onImport={() => {}}
    review={{ source_space_id: "a", destination_space_id: "b", expires_at: expires, packages: [{ extension_id: "ext_board", version: "1.0.0", publisher_id: "p", publisher_key_id: "k", manifest_sha256: "m", artifact_sha256: "x" }] } as unknown as SpaceSharedExtensionImportReview} />);

  it("lists each release and refuses an expired review", () => {
    expect(review(Date.now() + 60_000)).toContain("ext_board@1.0.0");
    expect(review(Date.now() + 60_000)).not.toContain('disabled=""');
    expect(review(Date.now() - 1)).toContain('disabled=""');
  });
});

describe("D17.8.9 removal", () => {
  it("says what removal does and only goes ahead on yes", () => {
    const asked: string[] = [];
    expect(confirmRemoval("Board", (message) => { asked.push(message); return false; })).toBe(false);
    expect(confirmRemoval("Board", () => true)).toBe(true);
    expect(asked[0]).toContain("Its access and grants will be revoked");
  });
});
