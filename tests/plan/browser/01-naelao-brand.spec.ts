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

  const splash = page.locator(".n-page").and(page.getByRole("status", { name: "Loading" }));
  try {
    await expect(splash).toBeVisible();
    await expect(splash).toHaveCSS("background-color", "rgb(250, 250, 247)");
    // The status says so to a screen reader; the mark itself is only decoration.
    const tile = splash.locator(".n-tile");
    await expect(tile).toHaveAttribute("aria-hidden", "true");
    await expect(tile).toHaveCSS("background-color", "rgb(23, 24, 28)");
    await expect(tile.locator('svg[viewBox="0 0 100 100"]')).toBeVisible();
    await expect(splash.locator("[role=progressbar]")).toHaveCount(0);
    const bounds = await tile.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        width: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        moving: document.getAnimations().filter((animation) => animation.playState === "running").length,
      };
    });
    expect(Math.abs(bounds.x - bounds.viewportWidth / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.y - bounds.viewportHeight / 2)).toBeLessThanOrEqual(1);
    expect(bounds.width).toBeLessThanOrEqual(bounds.viewportWidth);
    expect(bounds.moving).toBe(0);
  } finally {
    releaseSpaces();
  }
  await expect(splash).toBeHidden();
});

test("the chosen or the system's dark look is set before anything is painted", async ({ page }) => {
  // Notes the look at the moment the body appears, which is before the first paint and before the app runs.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      observer.disconnect();
      (window as unknown as { lookAtBody: string | null }).lookAtBody = document.documentElement.getAttribute("data-th");
    }).observe(document, { childList: true, subtree: true });
  });
  const lookAtBody = () => page.evaluate(() => (window as unknown as { lookAtBody: string | null }).lookAtBody);
  const login = page.locator("main.n-page");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/p/launchpad-e2e/login", { waitUntil: "domcontentloaded" });
  expect(await lookAtBody()).toBe("dark");
  await expect(login).toHaveCSS("background-color", "rgb(18, 19, 23)");
  await expect(login.locator('.n-brand .n-tile svg[viewBox="0 0 100 100"]')).toBeVisible();

  // The person's own choice wins over the system's.
  await page.evaluate(() => localStorage.setItem("naelao_theme", "light"));
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await lookAtBody()).toBe("light");
  await expect(login).toHaveCSS("background-color", "rgb(250, 250, 247)");
});
