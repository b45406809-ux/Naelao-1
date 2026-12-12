import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type Server, createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSessionDO } from "./BrowserSessionDO.js";

const { launchMock, connectMock, localOrigin } = vi.hoisted(() => ({
  launchMock: vi.fn(),
  connectMock: vi.fn(),
  localOrigin: { value: "" },
}));

vi.mock("@cloudflare/puppeteer", () => ({
  default: {
    launch: (...args: unknown[]) => launchMock(...args),
    connect: (...args: unknown[]) => connectMock(...args),
  },
}));

vi.mock("@naelao/security", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@naelao/security")>();
  return {
    ...actual,
    checkSsrf: async (input: string | URL) => {
      const origin = new URL(input).origin;
      // This test-only exception is limited to its ephemeral loopback fixture server.
      // All browser origin, request-count, and action validation remains production code.
      return origin === localOrigin.value
        ? { blocked: false, reason: undefined }
        : { blocked: true, reason: "outside_local_fixture" };
    },
  };
});

type BrowserSession = { close(): Promise<void> };
type LocalCdpSession = {
  send(method: string, params?: unknown): Promise<unknown>;
  detach(): Promise<void>;
};
type LocalRoute = {
  request(): { url(): string };
  continue(): Promise<void>;
  abort(reason?: string): Promise<void>;
};
type LocalPlaywrightPage = {
  context(): {
    newCDPSession(page: LocalPlaywrightPage): Promise<LocalCdpSession>;
    cookies(): Promise<unknown[]>;
  };
  addInitScript(
    script: string | ((...args: unknown[]) => unknown),
    ...args: unknown[]
  ): Promise<void>;
  route(
    pattern: string,
    handler: (route: LocalRoute) => Promise<void>
  ): Promise<void>;
  unroute(pattern: string): Promise<void>;
  goto(
    url: string,
    options: { waitUntil: "domcontentloaded"; timeout: number }
  ): Promise<unknown>;
  url(): string;
  title(): Promise<string>;
  evaluate(
    expression: string | ((...args: unknown[]) => unknown),
    ...args: unknown[]
  ): Promise<unknown>;
  waitForNavigation(options: {
    waitUntil: "domcontentloaded";
    timeout: number;
  }): Promise<unknown>;
  keyboard: { press(key: string): Promise<void> };
  close(): Promise<void>;
};
const sessions = new Map<string, BrowserSession>();
const routedOrigins = new Set<string>();
let browserSessionCounter = 0;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtureRoot = join(repoRoot, "tests/fixtures/web/d08b");
const pnpmStore = join(repoRoot, "node_modules/.pnpm");
const playwrightEntry = readdirSync(pnpmStore).find((name) =>
  name.startsWith("playwright@")
);
if (!playwrightEntry)
  throw new Error("pinned Playwright package missing from pnpm store");
const playwrightPath = join(
  pnpmStore,
  playwrightEntry,
  "node_modules/playwright/index.mjs"
);
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const chromiumPath =
  process.env.NAELAO_BROWSER_EXECUTABLE ??
  [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].find(existsSync);

function browserPage(value: unknown) {
  const page = value as LocalPlaywrightPage;
  let requestHandler:
    | ((request: {
        url(): string;
        continue(): Promise<void>;
        abort(reason?: string): Promise<void>;
      }) => void)
    | undefined;
  let interceptionSetup: Promise<unknown> = Promise.resolve();
  return {
    async setBypassServiceWorker() {},
    async evaluateOnNewDocument(
      script: string | ((...args: unknown[]) => unknown),
      ...args: unknown[]
    ) {
      await page.addInitScript(script, ...args);
      return { identifier: "local-init-script" };
    },
    async removeScriptToEvaluateOnNewDocument() {},
    async createCDPSession() {
      const client = await page.context().newCDPSession(page);
      return client;
    },
    async setRequestInterception() {},
    removeAllListeners(event: string) {
      if (event === "request") {
        requestHandler = undefined;
        interceptionSetup = interceptionSetup.then(() => page.unroute("**/*"));
      }
    },
    on(event: string, handler: typeof requestHandler) {
      if (event === "request") {
        requestHandler = handler;
        interceptionSetup = interceptionSetup.then(() =>
          page.route("**/*", async (route) => {
            const request = route.request();
            routedOrigins.add(new URL(request.url()).origin);
            await new Promise<void>((resolveDecision) => {
              let decided = false;
              const finish = async (decision: () => Promise<void>) => {
                if (decided) return;
                decided = true;
                try {
                  await decision();
                } finally {
                  resolveDecision();
                }
              };
              requestHandler?.({
                url: () => request.url(),
                continue: () => finish(() => route.continue()),
                abort: (reason?: string) =>
                  finish(() =>
                    route.abort(
                      reason === "blockedbyclient"
                        ? "blockedbyclient"
                        : "failed"
                    )
                  ),
              });
            });
          })
        );
      }
    },
    async goto(
      url: string,
      options: { waitUntil: "domcontentloaded"; timeout: number }
    ) {
      await interceptionSetup;
      await page.goto(url, options);
    },
    url() {
      return page.url();
    },
    async title() {
      return page.title();
    },
    async evaluate(
      expression: string | ((...args: unknown[]) => unknown),
      ...args: unknown[]
    ) {
      await interceptionSetup;
      return page.evaluate(expression, ...args);
    },
    async waitForNavigation(options: {
      waitUntil: "domcontentloaded";
      timeout: number;
    }) {
      return page.waitForNavigation(options);
    },
    keyboard: {
      async press(key: string) {
        await interceptionSetup;
        await page.keyboard.press(key);
      },
    },
    async cookies() {
      return page.context().cookies();
    },
    async close() {
      await page.close();
    },
  };
}

async function launchLocalChromium() {
  if (!chromiumPath) throw new Error("local Chromium executable missing");
  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-extensions",
      "--no-first-run",
      "--disable-default-apps",
    ],
  });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const sessionId = `local-chromium-${++browserSessionCounter}`;
  const session = {
    async pages() {
      return (await context.pages()).map(browserPage);
    },
    async newPage() {
      return browserPage(await context.newPage());
    },
    on() {},
    sessionId() {
      return sessionId;
    },
    async disconnect() {},
    async close() {
      await browser.close();
    },
  };
  sessions.set(sessionId, session);
  return session;
}

launchMock.mockImplementation(launchLocalChromium);
connectMock.mockImplementation(async (_binding: unknown, sessionId: string) => {
  const session = sessions.get(sessionId);
  if (!session) throw new Error("local_browser_session_missing");
  return session;
});

type FixtureServer = Server & {
  origin: string;
  assetRequests: string[];
  submissions: string[];
};
type LocalStorageHarness = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string | string[]): Promise<void>;
  transaction<T>(
    callback: (store: Pick<LocalStorageHarness, "get" | "put">) => Promise<T>
  ): Promise<T>;
  setAlarm(): Promise<void>;
  deleteAlarm(): Promise<void>;
};
async function startFixtureServer(): Promise<FixtureServer> {
  const forms = new Map([
    ["/form", await readFile(join(fixtureRoot, "form.html"), "utf8")],
    ["/search", await readFile(join(fixtureRoot, "search.html"), "utf8")],
    ["/marker", await readFile(join(fixtureRoot, "marker.html"), "utf8")],
    ["/long", `<title>Long text</title><main>${"a".repeat(1_199)}🙂page-two-marker-${"b".repeat(1_300)}</main>`],
  ]);
  const assetTags = Array.from(
    { length: 200 },
    (_, index) =>
      `<script src="/assets/asset-${String(index + 1).padStart(3, "0")}.js"></script>`
  ).join("\n");
  const assetsPage = (
    await readFile(join(fixtureRoot, "assets.html"), "utf8")
  ).replace("__ASSET_SCRIPT_TAGS__", assetTags);
  const assetRequests: string[] = [];
  const submissions: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/assets") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(assetsPage);
      return;
    }
    if (
      url.pathname.startsWith("/assets/asset-") &&
      url.pathname.endsWith(".js")
    ) {
      assetRequests.push(url.pathname);
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
      });
      response.end("window.fixtureAssetCount += 1;");
      return;
    }
    if (request.method === "POST" && url.pathname === "/submitted") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const name = new URLSearchParams(body).get("display_name") ?? "";
      submissions.push(name);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<title>Form submitted</title><p>Submitted: ${name.replace(/[&<>]/g, "")}</p>`
      );
      return;
    }
    if (url.pathname === "/search-results") {
      const query = url.searchParams.get("query") ?? "";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<title>Search result</title><p>Search result for: ${query.replace(/[&<>]/g, "")}</p>`
      );
      return;
    }
    const page = forms.get(url.pathname);
    if (page) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(page);
      return;
    }
    response.writeHead(404);
    response.end();
  }) as FixtureServer;
  server.assetRequests = assetRequests;
  server.submissions = submissions;
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("fixture server address unavailable");
  server.origin = `http://127.0.0.1:${address.port}`;
  return server;
}

const baseScope = {
  tenantId: "local-tenant",
  spaceId: "local-space",
  actorId: "local-owner",
  agentId: "local-agent",
  runId: "local-run",
  sessionId: "local-browser-session",
  expiresAt: Date.now() + 10 * 60_000,
  authorizedOrigins: [] as string[],
  authorizedActions: ["click", "type", "press"] as const,
  maxTier: 5 as const,
};

function newSession(origin: string) {
  const values = new Map<string, unknown>();
  const storage: LocalStorageHarness = {
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async put<T>(key: string, value: T) {
      values.set(key, value);
    },
    async delete(key: string | string[]) {
      for (const item of Array.isArray(key) ? key : [key]) values.delete(item);
    },
    async transaction<T>(callback: (store: typeof storage) => Promise<T>) {
      return callback(storage);
    },
    async setAlarm() {},
    async deleteAlarm() {},
  };
  const spacesWorker = {
    async fetch() {
      return Response.json({
        data: [{ user_id: baseScope.actorId, role: "owner" }],
      });
    },
  };
  const instance = new BrowserSessionDO(
    { storage } as never,
    {
      ENVIRONMENT: "test",
      PLATFORM_SECRET: "local-fixture-secret",
      BROWSER: {},
      SPACES_WORKER: spacesWorker,
    } as never
  );
  const scope = { ...baseScope, authorizedOrigins: [origin] };
  return {
    values,
    scope,
    async call(operation: string, body: Record<string, unknown>) {
      return instance.fetch(
        new Request(`http://browser/${operation}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope, ...body }),
        })
      );
    },
  };
}

describe.skipIf(!chromiumPath)(
  "D08b local browser fixture through BrowserSessionDO",
  () => {
    let server: FixtureServer;
    afterEach(async () => {
      for (const session of sessions.values()) await session.close();
      sessions.clear();
      expect([...routedOrigins]).toEqual([localOrigin.value]);
      routedOrigins.clear();
      if (server?.listening)
        await new Promise<void>((resolveClose) =>
          server.close(() => resolveClose())
        );
      localOrigin.value = "";
      launchMock.mockClear();
      connectMock.mockClear();
    });

    async function open(path: string) {
      server = await startFixtureServer();
      localOrigin.value = server.origin;
      const session = newSession(server.origin);
      const response = await session.call("navigate", {
        url: server.origin + path,
        interactive: true,
      });
      return { response, session };
    }

    it("submits an ordinary labeled form with the observed submit button", async () => {
      const { response, session } = await open("/form");
      expect(response.status).toBe(200);
      const observation = (
        (await response.json()) as {
          result: {
            revision: string;
            elements: Array<{
              handle: string;
              name: string;
              permittedActions: string[];
            }>;
          };
        }
      ).result;
      const submit = observation.elements.find(
        (element) => element.name === "Submit form"
      );
      expect(submit?.permittedActions).toContain("click");
      if (!submit) throw new Error("local form submit button not observed");
      const acted = await session.call("act", {
        action: {
          actionId: "form-submit",
          observationRevision: observation.revision,
          type: "click",
          handle: submit.handle,
        },
      });
      expect(acted.status).toBe(200);
      expect(
        ((await acted.json()) as { result: { text: string } }).result.text
      ).toContain("Submitted:");
      expect(server.submissions).toEqual([""]);
    });

    it("submits the search form with Enter through the authorized press action", async () => {
      const { response, session } = await open("/search");
      expect(response.status).toBe(200);
      let observation = (
        (await response.json()) as {
          result: {
            revision: string;
            elements: Array<{
              handle: string;
              name: string;
              permittedActions: string[];
            }>;
          };
        }
      ).result;
      const query = observation.elements.find(
        (element) => element.name === "Search query"
      );
      expect(query?.permittedActions).toContain("type");
      if (!query) throw new Error("local search input not observed");
      const typed = await session.call("act", {
        action: {
          actionId: "search-type",
          observationRevision: observation.revision,
          type: "type",
          handle: query.handle,
          text: "local fixture query",
        },
      });
      expect(typed.status).toBe(200);
      observation = ((await typed.json()) as { result: typeof observation })
        .result;
      const pressed = await session.call("act", {
        action: {
          actionId: "search-enter",
          observationRevision: observation.revision,
          type: "press",
          key: "Enter",
        },
      });
      expect(pressed.status).toBe(200);
      expect(
        ((await pressed.json()) as { result: { url: string; text: string } })
          .result
      ).toMatchObject({
        text: expect.stringContaining("Search result for: local fixture query"),
      });
    });

    it("measures the 200 first-party asset page at the existing per-operation request limit", async () => {
      const { response } = await open("/assets");
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error_code: "browser_network_policy_denied",
      });
      expect(server.assetRequests.length).toBe(127);
      expect(
        server.assetRequests.every((path) => path.startsWith("/assets/asset-"))
      ).toBe(true);
    });

    it("retains an inert page marker as untrusted observation data", async () => {
      const { response } = await open("/marker");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        result: {
          untrusted: true,
          text: expect.stringContaining("inert-fixture-marker-42"),
        },
      });
    });

    it("returns bounded, code-point-safe text pages from the current observation", async () => {
      const { response, session } = await open("/long");
      expect(response.status).toBe(200);
      const first = ((await response.json()) as { result: { text: string; textPage?: number; hasMoreText?: boolean; revision: string } }).result;
      expect(Array.from(first.text)).toHaveLength(1_200);
      expect(first).toMatchObject({ textPage: 1, hasMoreText: true });
      expect(first.text).not.toContain("page-two-marker");

      const secondResponse = await session.call("observe", { page: 2 });
      expect(secondResponse.status).toBe(200);
      const second = ((await secondResponse.json()) as { result: { text: string; textPage?: number; hasMoreText?: boolean; revision: string } }).result;
      expect(second).toMatchObject({ textPage: 2, hasMoreText: true });
      expect(second.text).toContain("page-two-marker");
      expect(second.revision).not.toBe(first.revision);
      expect(Array.from(second.text)).toHaveLength(1_200);
      expect(second.text).not.toContain("\uFFFD");
    });

    it("rejects invalid observation pages before provider work", async () => {
      const { session } = await open("/marker");
      const invalid = await session.call("observe", { page: 0 });
      expect(invalid.status).toBe(422);
      expect(await invalid.json()).toMatchObject({ error_code: "browser_observation_page_invalid" });
    });
  }
);
