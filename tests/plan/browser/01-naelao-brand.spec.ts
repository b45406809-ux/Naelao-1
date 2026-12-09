import { expect, test } from "@playwright/test";

test("Naelao brand mark stays centered and reduced-motion safe during delayed shell boot", async ({
  page,
}, testInfo) => {
  const signup = await page.request.post(
    "http://127.0.0.1:8788/v1/spaces/space-bot-e2e/end-users/signup",
    {
      data: {
        email: `brand-boot-${testInfo.project.name}-${crypto.randomUUID()}@example.test`,
        password: "browser-test-password",
        display_name: "Brand Boot Test Owner",
      },
    }
  );
  expect(signup.status()).toBe(201);
  const session = (await signup.json()) as {
    end_user_id: string;
    session_token: string;
    expires_at: string;
  };
  await page.addInitScript(
    ({ spaceId, credentials }) => {
      localStorage.setItem(
        `naelao_product_session:${spaceId}`,
        JSON.stringify(credentials)
      );
    },
    { spaceId: "space-bot-e2e", credentials: session }
  );
  await page.emulateMedia({ reducedMotion: "reduce" });

  let releaseSpaces!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseSpaces = resolve;
  });
  await page.route("**/v1/spaces/space-bot-e2e/my-spaces*", async (route) => {
    await held;
    await route.continue();
  });
  const spacesRequest = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname.endsWith(
        "/v1/spaces/space-bot-e2e/my-spaces"
      )
  );
  await page.goto("/p/launchpad-e2e/bots", { waitUntil: "domcontentloaded" });
  await spacesRequest;

  const status = page.getByRole("status").filter({ hasText: "Loading…" });
  await expect(status).toBeVisible();
  const mark = page.locator('svg[viewBox="0 0 100 100"]');
  await expect(mark).toBeVisible();
  expect(
    await mark.locator("g.naelao-brand-bob > path").first().getAttribute("fill")
  ).toBe("#2F55E8");
  const bounds = await status.locator("..").evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const brandBob = element.querySelector(".naelao-brand-bob");
    return {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      width: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      animation: brandBob
        ? getComputedStyle(brandBob).animationName
        : "missing",
    };
  });
  expect(Math.abs(bounds.x - bounds.viewportWidth / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(bounds.y - bounds.viewportHeight / 2)).toBeLessThanOrEqual(1);
  expect(bounds.width).toBeLessThanOrEqual(bounds.viewportWidth);
  expect(bounds.animation).toBe("none");

  releaseSpaces();
  await expect(status).toBeHidden();
});
