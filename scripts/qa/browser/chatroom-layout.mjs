#!/usr/bin/env node
// Chat room layout check (chatroom-fixes H1). Opens one bot chat with a saved QA storage state
// at three sizes and asserts that the chat fills the window:
//   - the composer's bottom edge is within 48 px of the viewport bottom
//   - the chat card is at least 60 % of the viewport height
// Exits 1 on any failure. Staging only by default; never prints credentials.
//
// Usage:
//   node scripts/qa/browser/chatroom-layout.mjs --url <chat url> --state .qa-storage-state/<file>.json
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const ORIGIN = "https://naelao-shell-staging.pages.dev";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = arg("url");
const state = arg("state");
if (!url || !state) {
  console.error("usage: --url <chat url> --state <storage state json>");
  process.exit(2);
}
if (!url.startsWith(ORIGIN)) {
  console.error(`refusing: url must start with ${ORIGIN}`);
  process.exit(2);
}

const sizes = [
  ["desktop-900", { viewport: { width: 1440, height: 900 } }],
  ["desktop-1200", { viewport: { width: 1440, height: 1200 } }],
  ["iphone-13", devices["iPhone 13"]],
];

const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, opts] of sizes) {
    const ctx = await browser.newContext({ ...opts, storageState: state });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(4000);
    const m = await page.evaluate(() => {
      const vh = window.innerHeight;
      const composer = document.querySelector(".chat-input-area");
      const card = document.querySelector("section.lp-cv-chat");
      const c = composer?.getBoundingClientRect();
      const k = card?.getBoundingClientRect();
      return {
        vh,
        composerBottom: c ? Math.round(c.bottom) : null,
        cardHeight: k ? Math.round(k.height) : null,
      };
    });
    const gap = m.composerBottom == null ? Infinity : m.vh - m.composerBottom;
    const cardShare = m.cardHeight == null ? 0 : m.cardHeight / m.vh;
    const ok = gap <= 48 && cardShare >= 0.6;
    if (!ok) failed++;
    console.log(JSON.stringify({ size: name, ok, viewportHeight: m.vh, composerGapPx: Number.isFinite(gap) ? gap : null, cardHeightPx: m.cardHeight, cardShare: Number(cardShare.toFixed(2)) }));
    await ctx.close();
  }
} finally {
  await browser.close();
}
if (failed) {
  console.log(`FAIL: ${failed} of ${sizes.length} sizes`);
  process.exit(1);
}
console.log("PASS");
