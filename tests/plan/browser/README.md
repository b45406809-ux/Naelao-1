# Browser plan tests

Run the plan browser suite with `pnpm --filter @naelao/tests test:browser-plan`. Select tests with `-- --grep J1.3` or `-- --grep J2.1`. The plan config starts the local Space worker, API fixture, and shell.

The four projects are desktop Chromium (1280×800), mobile Chromium (Pixel 7, 412×915), mobile WebKit (iPhone 13, 390×844), and tablet (iPad 7th generation, 810×1080). Playwright installs the browser engines with `pnpm exec playwright install chromium webkit`; on Linux CI, use `pnpm exec playwright install --with-deps chromium webkit`.

For a corporate proxy, export `HTTPS_PROXY` (and `HTTP_PROXY` when required) before installing browser binaries or running staging tests. Use `NO_PROXY=localhost,127.0.0.1` for local fixture servers. Set `NAELAO_BROWSER_EXECUTABLE` to an installed Chromium binary when Playwright cannot locate the browser. Set `NAELAO_SHELL_URL` only when intentionally testing a deployed shell; default browser tests use the local shell.
