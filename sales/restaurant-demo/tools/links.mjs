// Prints personal demo links for prospect prep packs, using the same mapping as make.html.
//   node sales/restaurant-demo/tools/links.mjs <pack.json>... [--opts opts.json] [--base URL] [--json]
// Packs and opts stay outside the repo (they hold real prospect data). opts.json maps a pack's
// slug to overrides: { "celestine": { "about": "...", "veg": "...", "sys": "Resy", "price": 10000 } }.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deflateRawSync } from "node:zlib";

const require = createRequire(import.meta.url);
const P = require("../public/pack.js");
const args = process.argv.slice(2);
let base = "https://naelao-restaurant-demo.pages.dev/", opts = {}, asJson = false;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--base") base = args[++i];
  else if (args[i] === "--opts") opts = JSON.parse(readFileSync(args[++i], "utf8"));
  else if (args[i] === "--json") asJson = true;
  else files.push(args[i]);
}
const out = [];
for (const f of files) {
  const pack = JSON.parse(readFileSync(f, "utf8"));
  const link = P.fromPack(pack, opts[pack.slug] || {});
  const d = await P.encodeExtra(link.extra, (b) => new Uint8Array(deflateRawSync(b, { level: 9 })));
  const q = P.query(link, d);
  out.push({ slug: pack.slug, name: link.name, demo: base + "?" + q, site: base + "site/?" + q, chars: (base + "?" + q).length, extra: link.extra });
}
if (asJson) console.log(JSON.stringify(out, null, 2));
else for (const o of out) console.log(`${o.name}\n  owner demo (${o.chars} chars): ${o.demo}\n  guest site: ${o.site}\n`);
