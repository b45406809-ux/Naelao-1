import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// D22.W12 / D22.M6.3: installable PWA with an offline shell. Checks the files the browser reads.
const SHELL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell");
const read = (rel: string) => readFileSync(join(SHELL, rel), "utf8");

describe("D22.W12 PWA manifest", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest")) as {
    name: string; short_name: string; start_url: string; scope: string; display: string;
    theme_color: string; icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  };

  it("declares the install fields a browser requires", () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("lists icons that exist in public/ with a size the browser can use", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      expect(existsSync(join(SHELL, "public", icon.src))).toBe(true);
      expect(icon.sizes === "any" || /^\d+x\d+$/.test(icon.sizes)).toBe(true);
    }
    expect(manifest.icons.some((icon) => icon.purpose.includes("any"))).toBe(true);
  });

  it("is linked from the root layout metadata", () => {
    expect(read("src/app/layout.tsx")).toContain('manifest: "/manifest.webmanifest"');
  });
});

describe("D22.W12 offline shell", () => {
  it("ships the offline page the service worker falls back to", () => {
    expect(existsSync(join(SHELL, "public/offline.html"))).toBe(true);
    // The one script is a same-origin file that lists saved chats; nothing inline.
    expect(read("public/offline.html")).not.toMatch(/<script(?![^>]*\ssrc="\/offline\.js")/i);
    expect(read("public/offline.js")).not.toContain("innerHTML");
  });

  it("never caches API responses or build assets", () => {
    const sw = read("public/sw.js");
    expect(sw).toContain('url.pathname.startsWith("/api/")');
    expect(sw).toContain('url.pathname.startsWith("/_next/")');
    expect(sw).toContain('request.mode !== "navigate"');
    // The only cache write is the precache of the offline assets at install time.
    expect(sw.match(/\.put\(/g)).toBeNull();
    expect(sw).toContain("caches.match(asset ?? \"/offline.html\"");
  });

  it("keeps the push receiver intact", () => {
    expect(read("public/sw.js")).toContain('addEventListener("push"');
  });
});
