# Browser plan tests

Run the plan browser suite with `pnpm --filter @naelao/tests test:browser-plan`. Select tests with `-- --grep J1.3` or `-- --grep J2.1`. The plan config starts the local Space worker, API fixture, and shell.

The four projects are desktop Chromium (1280×800), mobile Chromium (Pixel 7, 412×915), mobile WebKit (iPhone 13, 390×844), and tablet (iPad 7th generation, 810×1080). Playwright installs the browser engines with `pnpm exec playwright install chromium webkit`; on Linux CI, use `pnpm exec playwright install --with-deps chromium webkit`.

J1.3, J1.5, J1.6, and J2.1 create a run-scoped `qa-*` tenant, product and Space fixture through the local-only browser test endpoint. J1.5 also creates a disposable child Space and captures invitation mail with the local fake provider. J1.6 verifies the WhatsApp login control is hidden when the local Worker has no configured sender. J2.5 creates and archives a Project in that isolated fixture; only the template-installation association is supplied by the browser fixture, while archive, cleanup and cleanup-status requests use the local Workers and temporary D1. The local Wrangler D1 store is removed during shutdown. Other runtime journeys keep their stable fixture IDs. The deployed-shell URL option only changes the page origin; the API fixture remains local, so this is not staging acceptance.

For a corporate proxy, export `HTTPS_PROXY` (and `HTTP_PROXY` when required) before installing browser binaries. Use `NO_PROXY=localhost,127.0.0.1` for local fixture servers. Set `NAELAO_BROWSER_EXECUTABLE` to an installed Chromium binary when Playwright cannot locate the browser. Default browser tests use the local shell and API fixture.
