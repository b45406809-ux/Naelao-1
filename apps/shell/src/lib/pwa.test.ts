// D22.W12 / D22.M6.3: the files that make the shell installable, receive pushes and read offline.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const pub = (path: string) => fileURLToPath(new URL(`../../public${path}`, import.meta.url));
const manifest = JSON.parse(readFileSync(pub("/manifest.webmanifest"), "utf8")) as { icons: Array<{ src: string; sizes: string; type: string; purpose: string }> };
const pngSize = (path: string) => { const data = readFileSync(pub(path)); expect(data.subarray(1, 4).toString()).toBe("PNG"); return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`; };

function worker() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: Array<{ title: string; options: { data: { path: string }; icon: string; badge: string } }> = [];
  const opened: string[] = [];
  const self = {
    location: { origin: "https://app.example" },
    addEventListener: (name: string, run: (event: unknown) => void) => { handlers[name] = run; },
    registration: { showNotification: async (title: string, options: never) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url); }, claim: async () => {} },
    skipWaiting: vi.fn(),
  };
  const added: string[] = [];
  const caches = { open: async () => ({ addAll: async (list: string[]) => { added.push(...list); } }), keys: async () => [], delete: async () => true, match: async (url: string) => `cached:${url}` };
  vm.runInNewContext(readFileSync(pub("/sw.js"), "utf8"), { self, caches, URL, fetch: async () => { throw new Error("offline"); } });
  const fire = async (name: string, event: Record<string, unknown>) => { let done: unknown; handlers[name]!({ ...event, waitUntil: (p: unknown) => { done = p; }, respondWith: (p: unknown) => { done = p; } }); return await done; };
  return { fire, shown, opened, added };
}
const push = async (url?: unknown) => {
  const sw = worker();
  await sw.fire("push", { data: { json: () => ({ title: "T", body: "B", url }) } });
  const note = sw.shown[0]!.options;
  await sw.fire("notificationclick", { notification: { data: note.data, close: () => {} } });
  return { note, opened: sw.opened[0] };
};

describe("installable PWA", () => {
  it("lists PNG icons at 192 and 512 and a maskable one, with real files of those sizes", () => {
    const png = manifest.icons.filter((icon) => icon.type === "image/png");
    for (const [sizes, purpose] of [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]) {
      expect(png.some((icon) => icon.sizes === sizes && icon.purpose === purpose), `${sizes} ${purpose}`).toBe(true);
    }
    for (const icon of png) expect(pngSize(icon.src)).toBe(icon.sizes);
  });

  it("uses icons that exist for notifications and opens the pushed path", async () => {
    const { note, opened } = await push("/approvals");
    expect(pngSize(note.icon)).toBe("192x192");
    pngSize(note.badge);
    expect(note.data.path).toBe("/approvals");
    expect(opened).toBe("https://app.example/approvals");
  });

  it("never opens another origin", async () => {
    for (const bad of ["https://evil.example/x", "//evil.example", "/\\evil.example", 7, undefined]) {
      expect((await push(bad)).opened).toBe("https://app.example/notifications");
    }
  });

  it("precaches the offline page with its script, and serves them when the network is down", async () => {
    const sw = worker();
    await sw.fire("install", {});
    expect(sw.added).toContain("/offline.html");
    expect(sw.added).toContain("/offline.js");
    expect(await sw.fire("fetch", { request: { method: "GET", mode: "navigate", url: "https://app.example/bots/1" } })).toBe("cached:/offline.html");
    expect(await sw.fire("fetch", { request: { method: "GET", mode: "no-cors", url: "https://app.example/offline.js" } })).toBe("cached:/offline.js");
    expect(await sw.fire("fetch", { request: { method: "GET", mode: "cors", url: "https://app.example/api/naelao/x" } })).toBeUndefined();
  });
});

describe("offline page", () => {
  function open(stored: string | null) {
    type Node = { tag: string; textContent: string; children: Node[]; append: (...n: Node[]) => void };
    const node = (tag: string): Node => ({ tag, textContent: "", children: [], append(...n) { this.children.push(...n); } });
    const root = node("div");
    vm.runInNewContext(readFileSync(pub("/offline.js"), "utf8"), {
      localStorage: { getItem: () => stored },
      document: { getElementById: () => root, createElement: node },
    });
    const text = (n: Node): string => [n.textContent, ...n.children.map(text)].join(" ");
    return { root, text: text(root) };
  }

  it("shows the cached chats as plain text", () => {
    const { text } = open(JSON.stringify({ owner: "o", chats: [{ id: "s1", title: "Ada", messages: [{ role: "user", text: "<img src=x>" }, { role: "assistant", text: "Done" }] }] }));
    expect(text).toContain("Ada");
    expect(text).toContain("<img src=x>");
    expect(text).toContain("Done");
  });

  it("shows nothing for no cache or a broken one", () => {
    expect(open(null).root.children).toEqual([]);
    expect(open("{not json").root.children).toEqual([]);
  });

  it("says it is read-only", () => {
    expect(readFileSync(pub("/offline.html"), "utf8")).toMatch(/read-only/i);
  });
});
