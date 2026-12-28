// Builds the Run by Agents use-case directory (agentusecases.naelao.com) into ./dist.
// Plain Node, no dependencies: node sales/run-by-agents/build.mjs
//
// Content lives in content/business-ideas/*.json (long write-ups) and content/use-cases/*.json
// (short everyday use cases added by the daily run). See README.md for the fields.
// Output: one page per use case, category pages, an index, About, For agents and Newsletter pages,
// sitemap.xml, robots.txt, llms.txt, llms-full.txt, feed.xml (RSS), feed.json (JSON Feed) and
// use-cases.json, with schema.org data on every page.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync, cpSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist");
const cfg = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
const BASE = cfg.baseUrl.replace(/\/$/, "");
const today = new Date().toISOString().slice(0, 10);

// ---------- content ----------
function load(dir, kind) {
  const p = join(root, "content", dir);
  if (!existsSync(p)) return [];
  return readdirSync(p)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const o = JSON.parse(readFileSync(join(p, f), "utf8"));
      o.kind = kind;
      return o;
    });
}
const items = [...load("business-ideas", "business-idea"), ...load("use-cases", "use-case")];
const problems = [];
const seen = new Set();
for (const it of items) {
  for (const k of ["slug", "title", "category", "added", "summary"]) if (!it[k]) problems.push(`${it.slug || "?"}: missing ${k}`);
  if (!/^[a-z0-9-]+$/.test(it.slug || "")) problems.push(`${it.slug}: slug must be lowercase letters, digits and dashes`);
  if (seen.has(it.slug)) problems.push(`${it.slug}: duplicate slug`);
  seen.add(it.slug);
  if (!cfg.categories[it.category]) problems.push(`${it.slug}: unknown category ${it.category}`);
  const srcUrl = it.kind === "use-case" ? it.source?.url : it.source_urls?.[0];
  if (it.kind === "use-case" && !srcUrl) problems.push(`${it.slug}: use case needs source.url`);
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
items.sort((a, b) => b.added.localeCompare(a.added) || (b.seq || 0) - (a.seq || 0) || a.title.localeCompare(b.title));
const cats = Object.keys(cfg.categories).filter((c) => items.some((i) => i.category === c));
const catSlug = (c) => c.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const CAT_COLORS = ["#2147C9", "#1F6B3A", "#6B3FC4", "#C2551A", "#0E7C86", "#A3195B", "#4D6B1F", "#8A5A00", "#3F4FA8", "#5F636B"];
const catColor = (c) => CAT_COLORS[Object.keys(cfg.categories).indexOf(c) % CAT_COLORS.length];

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const strip = (h) => String(h ?? "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const url = (p) => `${BASE}${p}`;
const itemPath = (it) => `/use-cases/${it.slug}/`;
const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const sourceUrl = (it) => (it.kind === "use-case" ? it.source.url : it.source_urls?.[0] || "");
const sourceLabel = (it) => (it.kind === "use-case" ? [it.source.name, it.source.platform].filter(Boolean).join(", ") : strip(it.source_html).split(",")[0]);
const kindLabel = (it) => (it.kind === "business-idea" ? "Business idea" : "Use case");
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
function write(path, body) {
  const file = join(out, path.endsWith("/") ? `${path}index.html` : path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

const LOGO = `<svg aria-hidden="true" viewBox="0 0 100 100" width="34" height="34" style="display:block;flex:none"><rect width="100" height="100" rx="28" fill="#14121C"/><path d="M30 80A17 17 0 0 1 26 48A20 20 0 0 1 58 34A18 18 0 0 1 82 54A15 15 0 0 1 72 80Z" fill="#2F55E8"/><path d="M56 32L46 80" stroke="#fff" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round"/><rect x="34" y="50" width="8" height="18" rx="4" fill="#14121C" transform="rotate(-8 38 59)"/><rect x="58" y="50" width="8" height="18" rx="4" fill="#14121C" transform="rotate(8 62 59)"/></svg>`;

const CSS = `
:root{--ink:#17181c;--muted:#5f636b;--line:#dcdcd6;--soft:#f0f0ec;--bg:#fafaf7;--warm:#f3ede6;--blue:#2147C9;--orange:#C2551A;
--shadow:0 1px 2px rgba(20,20,30,.04),0 12px 32px rgba(20,20,30,.07);color-scheme:light}
*,*::before,*::after{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
h1,h2,h3,.brand,.display{font-family:"Space Grotesk",Inter,sans-serif;letter-spacing:-.01em;line-height:1.15;margin:0}
h1{font-size:clamp(32px,4.4vw,48px);font-weight:500}
h2{font-size:clamp(22px,2.6vw,28px);font-weight:500}
h3{font-size:18px;font-weight:600}
a{color:var(--ink)}
p{margin:0}
.wrap{max-width:1180px;margin:0 auto;padding:0 max(24px,env(safe-area-inset-left,0px))}
.skip{position:absolute;left:-999px}.skip:focus{left:12px;top:12px;background:#fff;padding:8px 12px;border-radius:10px;z-index:9}
a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
header.top{padding:20px 0}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.brandlink{display:flex;align-items:center;gap:10px;text-decoration:none}
.brand{font-size:20px;font-weight:700}.brand small{display:block;font:500 12px Inter,sans-serif;color:var(--muted);letter-spacing:0}
nav.links{display:flex;gap:4px;padding:4px;border-radius:999px;background:var(--soft);flex-wrap:wrap}
nav.links a{min-height:36px;display:inline-flex;align-items:center;padding:0 14px;border-radius:999px;font-size:13px;font-weight:600;color:var(--muted);text-decoration:none}
nav.links a[aria-current="page"],nav.links a:hover{background:#fff;color:var(--ink);box-shadow:0 1px 3px rgba(20,20,30,.1)}
.btn{min-height:44px;border-radius:999px;border:0;background:var(--ink);color:#fff;font:600 14px Inter,sans-serif;display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:0 20px;text-decoration:none;cursor:pointer}
.btn:hover{background:#000}.btn.ghost{background:#fff;color:var(--ink);border:1px solid var(--line)}.btn.ghost:hover{background:#f5f5f2}
.hero{padding:clamp(24px,4vw,48px) 0 clamp(28px,4vw,56px)}
.hero .wrap{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:clamp(24px,4vw,48px);align-items:stretch}
.hero .sub{font-size:17px;color:var(--muted);margin:16px 0 24px;max-width:34em}
.search{position:relative}
.search input{width:100%;min-height:52px;border-radius:14px;border:1px solid var(--line);padding:0 16px;font:15px Inter,sans-serif;background:#fff;color:var(--ink);outline:none}
.search input:focus{border-color:var(--ink);box-shadow:0 0 0 3px rgba(23,24,28,.08)}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}
.chip{display:inline-flex;align-items:center;gap:8px;min-height:34px;padding:0 14px;border-radius:999px;border:1px solid var(--line);background:#fff;font-size:13px;font-weight:600;text-decoration:none;color:var(--ink)}
.chip:hover{border-color:var(--ink)}.chip .n{color:var(--muted);font-weight:500}
.dot{width:9px;height:9px;border-radius:50%;flex:none;display:inline-block}
.stats{display:flex;gap:28px;margin-top:24px;flex-wrap:wrap}.stats b{display:block;font:500 26px "Space Grotesk",sans-serif}.stats small{color:var(--muted);font-size:13px}
.art{position:relative;border-radius:32px;background:var(--warm);min-height:420px;overflow:hidden}
.card{background:#fff;border-radius:22px;box-shadow:var(--shadow)}
.art .card{position:absolute;padding:16px;display:flex;flex-direction:column;gap:8px}
.art .a{left:8%;top:9%;width:min(320px,78%)}.art .b{left:34%;top:42%;width:min(330px,60%)}.art .c{left:12%;bottom:9%;width:min(340px,76%);flex-direction:row;align-items:center;gap:12px}
.label{font-size:11px;font-weight:600;letter-spacing:.06em;color:var(--muted);text-transform:uppercase}
.steps{display:flex;flex-direction:column;gap:6px;padding-left:12px;border-left:2px solid var(--orange);font-size:13px}
.av{width:26px;height:26px;border-radius:50%;color:#fff;font-weight:600;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex:none}
.fake{min-height:32px;padding:0 14px;border-radius:999px;background:var(--ink);color:#fff;font-size:12px;font-weight:600;display:inline-flex;align-items:center;white-space:nowrap}
section.band{padding:clamp(28px,4vw,48px) 0}
.head{display:flex;justify-content:space-between;align-items:end;gap:16px;flex-wrap:wrap;margin-bottom:20px}
.head p{color:var(--muted);max-width:36em}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}
a.uc{display:flex;flex-direction:column;gap:10px;padding:20px;text-decoration:none;color:var(--ink);transition:transform .15s,box-shadow .15s}
a.uc:hover{transform:translateY(-2px);box-shadow:0 1px 2px rgba(20,20,30,.05),0 18px 40px rgba(20,20,30,.1)}
.uc .meta{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);font-weight:600;flex-wrap:wrap}
.uc h3{font-size:18px}.uc p{color:var(--muted);font-size:14px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.uc .foot{margin-top:auto;display:flex;justify-content:space-between;gap:10px;font-size:12px;color:var(--muted);padding-top:10px;border-top:1px solid #ececE6}
.uc .price{color:var(--ink);font-weight:600}
.pill{display:inline-flex;align-items:center;min-height:22px;padding:0 9px;border-radius:999px;background:var(--soft);font-size:11px;font-weight:600;color:var(--ink)}
.signup{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:center;padding:clamp(20px,3vw,32px);border-radius:32px;background:var(--warm)}
.signup form{display:flex;gap:10px;flex-wrap:wrap}.signup input{flex:1 1 220px;min-height:48px;border-radius:14px;border:1px solid var(--line);padding:0 14px;font:15px Inter,sans-serif;background:#fff}
.note{font-size:12.5px;color:var(--muted);margin-top:10px}
.agents{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.agents a{display:block;padding:16px;text-decoration:none}.agents code{font:600 13px ui-monospace,SFMono-Regular,Menlo,monospace}.agents span{display:block;color:var(--muted);font-size:13px;margin-top:4px}
.crumbs{font-size:13px;color:var(--muted);display:flex;gap:6px;flex-wrap:wrap}.crumbs a{color:var(--muted)}
article.page{padding:12px 0 48px}
.lead{font-size:18px;color:var(--muted);margin-top:14px;max-width:40em}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:24px 0}
.figs div{padding:16px 18px}.figs b{display:block;font:500 24px "Space Grotesk",sans-serif;line-height:1.2}.figs small{color:var(--muted);font-size:13px}
.cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.cols>div{background:#fff;border-radius:22px;box-shadow:var(--shadow);padding:20px}
.cols h4,.box h4{margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.cols p,.cols li{margin:0 0 10px;font-size:15px}.cols ul{margin:0 0 10px;padding-left:18px}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:16px}
.box{border-radius:22px;padding:20px}.box.warn{background:rgba(180,35,24,.06)}.box.warn h4{color:#b42318}.box.fit{background:var(--warm)}
.src{margin-top:20px;font-size:14px;color:var(--muted)}.src a{color:var(--ink)}
.prompt{position:relative;background:#14121C;color:#f4f4f0;border-radius:18px;padding:50px 18px 18px;font:13.5px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap}
.prompt button{position:absolute;top:10px;right:10px;min-height:32px;border-radius:999px;border:0;padding:0 12px;font:600 12px Inter,sans-serif;cursor:pointer;background:#fff;color:var(--ink)}
.body{max-width:760px}.body h2{margin:32px 0 12px}.body p,.body li{font-size:16px}.body ul,.body ol{padding-left:20px}.body p+p{margin-top:12px}
footer.bot{border-top:1px solid #e4e4df;margin-top:24px;padding:28px 0 40px;color:var(--muted);font-size:13px}
footer.bot .wrap{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}footer.bot a{color:var(--muted)}
#results:empty{display:none}
@media(max-width:900px){.hero .wrap,.signup,.two{grid-template-columns:minmax(0,1fr)}.cols{grid-template-columns:minmax(0,1fr)}.art{min-height:0;padding:20px;display:flex;flex-direction:column;gap:12px}.art .card{position:static;width:auto}}
@media(prefers-reduced-motion:reduce){a.uc{transition:none}}
`;

function page({ path, title, description, body, jsonld = [], type = "website", nav = "" }) {
  const full = path === "/" ? `${cfg.name}: everyday AI agent use cases` : `${title} | ${cfg.name}`;
  const navItem = (href, label, key) => `<a href="${href}"${nav === key ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url(path)}">
<meta property="og:type" content="${type}"><meta property="og:site_name" content="${esc(cfg.name)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${url(path)}">
<meta name="twitter:card" content="summary">
${cfg.verification?.google ? `<meta name="google-site-verification" content="${esc(cfg.verification.google)}">` : ""}${cfg.verification?.bing ? `<meta name="msvalidate.01" content="${esc(cfg.verification.bing)}">` : ""}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="application/rss+xml" title="${esc(cfg.name)}" href="/feed.xml">
<link rel="alternate" type="application/feed+json" title="${esc(cfg.name)}" href="/feed.json">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;700&display=swap" rel="stylesheet">
<style>${CSS.trim()}</style>
${jsonld.map(ld).join("\n")}
</head><body>
<a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap">
<a class="brandlink" href="/">${LOGO}<span class="brand">${esc(cfg.name)}<small>by Naelao</small></span></a>
<nav class="links" aria-label="Main">${navItem("/use-cases/", "Use cases", "all")}${navItem("/categories/", "Categories", "cats")}${navItem("/for-agents/", "For AI agents", "agents")}${navItem("/newsletter/", "Daily email", "news")}${navItem("/about/", "About", "about")}</nav>
</div></header>
<main id="main">
${body}
</main>
<footer class="bot"><div class="wrap"><span>${esc(cfg.name)} is a Naelao project. Every entry is written in our own words and links to its source. Updated ${fmtDate(today)}.</span><span><a href="/about/">About</a> · <a href="/for-agents/">For AI agents</a> · <a href="/feed.xml">RSS</a> · <a href="/llms.txt">llms.txt</a></span></div></footer>
</body></html>`;
}

function card(it) {
  const right = it.kind === "business-idea" ? `<span class="price">${esc(it.price)}</span>` : `<span>${esc(it.agent || "")}</span>`;
  return `<a class="uc card" href="${itemPath(it)}" data-cat="${esc(it.category)}">
<span class="meta"><span class="dot" style="background:${catColor(it.category)}"></span>${esc(it.category)}<span class="pill">${kindLabel(it)}</span></span>
<h3>${esc(it.title)}</h3><p>${esc(it.summary)}</p>
<span class="foot"><span>${fmtDate(it.added)}</span>${right}</span></a>`;
}

function signupBlock() {
  const n = cfg.newsletter;
  const form = n.formAction
    ? `<form action="${esc(n.formAction)}" method="post"><label class="skip" for="nl-email">Email</label><input id="nl-email" type="email" name="${esc(n.emailField)}" placeholder="you@business.com" required autocomplete="email"><button class="btn" type="submit">Get the daily email</button></form><p class="note">We send one email first so you can confirm. Then one email a day with the newest use cases. Unsubscribe in one click.</p>`
    : `<p class="note" style="margin-top:0">The daily email is being set up. Until then, follow new entries by <a href="/feed.xml">RSS</a>.</p>`;
  return `<div class="signup"><div><p class="label">Daily email</p><h2 style="margin-top:6px">New agent use cases, every morning</h2><p style="color:var(--muted);margin-top:8px">A short list of what people got AI agents to do yesterday, each with its source.</p></div><div>${form}</div></div>`;
}

const orgLd = { "@type": "Organization", "@id": `${BASE}/#naelao`, name: cfg.publisher.name, url: cfg.publisher.url, sameAs: cfg.publisher.sameAs };
const siteLd = { "@context": "https://schema.org", "@type": "WebSite", "@id": `${BASE}/#site`, name: cfg.name, url: `${BASE}/`, description: cfg.tagline, publisher: orgLd, inLanguage: "en" };
const crumbLd = (trail) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: trail.map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: url(p) })),
});
const listLd = (name, list) => ({
  "@context": "https://schema.org",
  "@type": "ItemList",
  name,
  numberOfItems: list.length,
  itemListElement: list.slice(0, 100).map((it, i) => ({ "@type": "ListItem", position: i + 1, url: url(itemPath(it)), name: it.title })),
});

// ---------- build ----------
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
if (existsSync(join(root, "static"))) cpSync(join(root, "static"), out, { recursive: true });
writeFileSync(join(out, "favicon.svg"), LOGO.replace('aria-hidden="true" ', 'xmlns="http://www.w3.org/2000/svg" ').replace(' width="34" height="34" style="display:block;flex:none"', ""));

const counts = Object.fromEntries(cats.map((c) => [c, items.filter((i) => i.category === c).length]));
const chips = (active) =>
  cats.map((c) => `<a class="chip" href="/category/${catSlug(c)}/"${active === c ? ' aria-current="page" style="border-color:var(--ink)"' : ""}><span class="dot" style="background:${catColor(c)}"></span>${esc(c)} <span class="n">${counts[c]}</span></a>`).join("");
const newest = items[0];
const thisWeek = items.filter((i) => (Date.parse(today) - Date.parse(i.added)) / 864e5 < 7).length;

// Home
const searchScript = `<script>
(function(){var q=document.getElementById('q'),box=document.getElementById('results'),idx=null;
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function run(){var t=q.value.trim().toLowerCase();if(!t){box.innerHTML='';return}
var load=idx?Promise.resolve(idx):fetch('/use-cases.json').then(function(r){return r.json()}).then(function(j){idx=j.items;return idx});
load.then(function(list){var words=t.split(/\\s+/);var hits=list.filter(function(i){var h=(i.title+' '+i.summary+' '+i.category+' '+(i.agent||'')).toLowerCase();return words.every(function(w){return h.indexOf(w)>-1})}).slice(0,24);
box.innerHTML='<div class="head"><h2>'+hits.length+(hits.length===24?'+':'')+' matching</h2></div><div class="grid">'+(hits.map(function(i){return '<a class="uc card" href="'+esc(i.path)+'"><span class="meta">'+esc(i.category)+'</span><h3>'+esc(i.title)+'</h3><p>'+esc(i.summary)+'</p></a>'}).join('')||'<p>No match yet. Try a shorter word.</p>')+'</div>';})}
q.addEventListener('input',run);})();
</script>`;
write(
  "/",
  page({
    path: "/",
    title: cfg.name,
    description: `${cfg.tagline} ${items.length} use cases so far, each with its source, sorted by category.`,
    jsonld: [siteLd, listLd("Latest AI agent use cases", items)],
    body: `<section class="hero"><div class="wrap">
<div><p class="label">Everyday AI agent use cases</p><h1 style="margin-top:10px">See what people already hand to AI agents, then do it yourself</h1>
<p class="sub">${esc(cfg.tagline)} New entries are added every day, written in our own words with a link to where each one came from.</p>
<div class="search"><label class="skip" for="q">Search use cases</label><input id="q" type="search" placeholder="Search, for example: bookings, Reddit, invoices" autocomplete="off"></div>
<div class="chips">${chips()}</div>
<div class="stats"><div><b>${items.length}</b><small>use cases</small></div><div><b>${cats.length}</b><small>categories</small></div><div><b>${thisWeek}</b><small>added this week</small></div></div>
</div>
<div class="art" aria-hidden="true">
<div class="card a"><span class="label">Newest</span><strong>${esc(newest.title)}</strong><span style="color:var(--muted);font-size:13px">${esc(newest.category)} · ${fmtDate(newest.added)}</span></div>
<div class="card b"><span style="display:flex;align-items:center;gap:8px"><span class="av" style="background:#2147C9">R</span><strong>Research agent</strong></span><span class="steps"><span>✓ Read yesterday's posts and videos</span><span>✓ Keep the ones with a real result</span><strong>○ Rewrite in plain words</strong><span style="color:var(--muted)">○ Link the source</span></span></div>
<div class="card c"><span class="av" style="background:#C2551A">A</span><span style="flex:1;font-size:13px">AI agents can read this whole site as text and data.</span><span class="fake">llms.txt</span></div>
</div></div></section>
<div class="wrap" id="results" aria-live="polite"></div>
<section class="band"><div class="wrap"><div class="head"><h2>Latest use cases</h2><p>Newest first. Tap one for the steps, the result and the source.</p></div>
<div class="grid">${items.slice(0, 48).map(card).join("\n")}</div>
${items.length > 48 ? `<p style="margin-top:20px"><a class="btn ghost" href="/use-cases/">See all ${items.length}</a></p>` : ""}
</div></section>
<section class="band"><div class="wrap">${signupBlock()}</div></section>
<section class="band"><div class="wrap"><div class="head"><h2>Built for AI agents too</h2><p>Assistants and agents can read every entry as plain text or data, free, as long as they link back.</p></div>
<div class="agents"><a class="card" href="/llms.txt"><code>/llms.txt</code><span>A short guide to this site for AI tools</span></a><a class="card" href="/use-cases.json"><code>/use-cases.json</code><span>Every use case as data</span></a><a class="card" href="/feed.xml"><code>/feed.xml</code><span>RSS feed of new entries</span></a><a class="card" href="/for-agents/"><code>/for-agents/</code><span>How agents can use this site</span></a></div></div></section>
${searchScript}`,
  })
);

// All use cases, paginated
const PER = 60;
const pages = Math.max(1, Math.ceil(items.length / PER));
for (let p = 1; p <= pages; p++) {
  const path = p === 1 ? "/use-cases/" : `/use-cases/page/${p}/`;
  const slice = items.slice((p - 1) * PER, p * PER);
  const pager = pages > 1 ? `<p style="margin-top:20px;display:flex;gap:10px">${p > 1 ? `<a class="btn ghost" href="${p === 2 ? "/use-cases/" : `/use-cases/page/${p - 1}/`}">Newer</a>` : ""}${p < pages ? `<a class="btn ghost" href="/use-cases/page/${p + 1}/">Older</a>` : ""}</p>` : "";
  write(
    path,
    page({
      path,
      nav: "all",
      title: p === 1 ? "All AI agent use cases" : `All AI agent use cases, page ${p}`,
      description: `Every AI agent use case on ${cfg.name}, newest first, with its category, date and source.`,
      jsonld: [listLd("All AI agent use cases", slice), crumbLd([[cfg.name, "/"], ["Use cases", "/use-cases/"]])],
      body: `<section class="band"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><span>Use cases</span></nav><h1 style="margin:10px 0 8px">All use cases</h1><p class="lead" style="margin-top:0">${items.length} so far, newest first.</p><div class="chips" style="margin-bottom:24px">${chips()}</div><div class="grid">${slice.map(card).join("\n")}</div>${pager}</div></section>`,
    })
  );
}

// Categories index + each category
write(
  "/categories/",
  page({
    path: "/categories/",
    nav: "cats",
    title: "AI agent use cases by category",
    description: `Browse ${items.length} AI agent use cases by category: ${cats.join(", ")}.`,
    jsonld: [crumbLd([[cfg.name, "/"], ["Categories", "/categories/"]])],
    body: `<section class="band"><div class="wrap"><h1>Categories</h1><div class="grid" style="margin-top:24px">${cats
      .map((c) => `<a class="uc card" href="/category/${catSlug(c)}/"><span class="meta"><span class="dot" style="background:${catColor(c)}"></span>${counts[c]} use cases</span><h3>${esc(c)}</h3><p>${esc(cfg.categories[c])}</p></a>`)
      .join("")}</div></div></section>`,
  })
);
for (const c of cats) {
  const list = items.filter((i) => i.category === c);
  const path = `/category/${catSlug(c)}/`;
  write(
    path,
    page({
      path,
      nav: "cats",
      title: `${c} use cases for AI agents`,
      description: `${cfg.categories[c]} ${list.length} real examples, each with its source.`,
      jsonld: [
        { "@context": "https://schema.org", "@type": "CollectionPage", name: `${c} use cases for AI agents`, url: url(path), isPartOf: { "@id": `${BASE}/#site` } },
        listLd(`${c} use cases`, list),
        crumbLd([[cfg.name, "/"], ["Categories", "/categories/"], [c, path]]),
      ],
      body: `<section class="band"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href="/categories/">Categories</a><span>/</span><span>${esc(c)}</span></nav>
<h1 style="margin:10px 0 0">${esc(c)} use cases</h1><p class="lead">${esc(cfg.categories[c])}</p><div class="chips" style="margin:20px 0 24px">${chips(c)}</div><div class="grid">${list.map(card).join("\n")}</div></div></section>`,
    })
  );
}

// Detail pages
function detailBody(it) {
  if (it.kind === "business-idea") {
    return `<div class="figs">${it.figures.map((f) => `<div class="card"><b>${esc(f.value)}</b><small>${esc(f.note)}</small></div>`).join("")}${it.figures.some((f) => f.value === it.start) ? "" : `<div class="card"><b>${esc(it.start)}</b><small>${esc(it.start_note)}</small></div>`}</div>
<div class="cols">${it.sections_html}</div>
<div class="two"><div class="box warn"><h4>Watch out</h4><p>${it.watch_out_html}</p></div><div class="box fit"><h4>Where it fits Naelao</h4><p>${it.naelao_fit_html}</p></div></div>
<p class="src">Source: ${it.source_html}</p>`;
  }
  const steps = (it.steps || []).map((s) => `<li>${esc(s)}</li>`).join("");
  return `<div class="body">
${it.who ? `<h2>Who did it</h2><p>${esc(it.who)}</p>` : ""}
${steps ? `<h2>What the agent does</h2><ol>${steps}</ol>` : ""}
${it.result ? `<h2>How it went</h2><p>${esc(it.result)}</p>` : ""}
${it.tools?.length ? `<h2>Tools</h2><p>${it.tools.map(esc).join(", ")}</p>` : ""}
${it.prompt ? `<h2>Try it yourself</h2><p style="margin-bottom:12px;color:var(--muted)">A starting prompt in our own words. Adjust it to your tools.</p><div class="prompt"><button type="button" onclick="navigator.clipboard.writeText(this.nextElementSibling.textContent);this.textContent='Copied'">Copy</button><span>${esc(it.prompt)}</span></div>` : ""}
${it.watch_out ? `<div class="box warn" style="margin-top:24px"><h4>Watch out</h4><p>${esc(it.watch_out)}</p></div>` : ""}
<p class="src">Source: <a href="${esc(it.source.url)}" rel="nofollow noopener">${esc(it.source.name)}</a>${it.source.platform ? `, ${esc(it.source.platform)}` : ""}${it.source.date ? `, ${fmtDate(it.source.date)}` : ""}. Summarised in our own words.</p>
</div>`;
}
for (const it of items) {
  const path = itemPath(it);
  const related = items.filter((i) => i.category === it.category && i.slug !== it.slug).slice(0, 3);
  const src = sourceUrl(it);
  const articleLd = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: it.title,
    description: it.summary,
    datePublished: it.added,
    dateModified: it.updated || it.added,
    articleSection: it.category,
    mainEntityOfPage: url(path),
    author: orgLd,
    publisher: orgLd,
    isPartOf: { "@id": `${BASE}/#site` },
    ...(src ? { isBasedOn: src, citation: src } : {}),
  };
  write(
    path,
    page({
      path,
      type: "article",
      title: it.title,
      description: it.summary.length > 158 ? `${it.summary.slice(0, 155).replace(/\s+\S*$/, "")}…` : it.summary,
      jsonld: [articleLd, crumbLd([[cfg.name, "/"], [it.category, `/category/${catSlug(it.category)}/`], [it.title, path]])],
      body: `<article class="page"><div class="wrap">
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href="/category/${catSlug(it.category)}/">${esc(it.category)}</a></nav>
<p class="meta" style="display:flex;gap:8px;align-items:center;margin-top:16px;font-size:13px;color:var(--muted);font-weight:600"><span class="dot" style="background:${catColor(it.category)}"></span>${esc(it.category)} <span class="pill">${kindLabel(it)}</span> Added ${fmtDate(it.added)}</p>
<h1 style="margin-top:10px">${esc(it.title)}</h1><p class="lead">${esc(it.summary)}</p>
${detailBody(it)}
</div></article>
${related.length ? `<section class="band"><div class="wrap"><div class="head"><h2>More ${esc(it.category.toLowerCase())} use cases</h2></div><div class="grid">${related.map(card).join("")}</div></div></section>` : ""}
<section class="band"><div class="wrap">${signupBlock()}</div></section>`,
    })
  );
  // Plain data copy for agents
  writeFileSync(join(out, "use-cases", `${it.slug}.json`), JSON.stringify(dataOf(it), null, 2));
}

function dataOf(it) {
  const base = { slug: it.slug, url: url(itemPath(it)), path: itemPath(it), kind: it.kind, title: it.title, summary: it.summary, category: it.category, added: it.added };
  if (it.kind === "business-idea")
    return { ...base, price: it.price, price_note: it.price_note, start_cost: it.start, start_note: it.start_note, details: strip(it.sections_html), watch_out: strip(it.watch_out_html), source: strip(it.source_html), source_urls: it.source_urls };
  return { ...base, agent: it.agent, who: it.who, steps: it.steps, result: it.result, tools: it.tools, prompt: it.prompt, watch_out: it.watch_out, source: it.source };
}

// About
write(
  "/about/",
  page({
    path: "/about/",
    nav: "about",
    title: "About Run by Agents and Naelao",
    description: "Run by Agents is a free directory of everyday AI agent use cases, made by Naelao, which gives one person a crew of AI agents that show their plan and ask before they spend.",
    jsonld: [{ "@context": "https://schema.org", "@type": "AboutPage", url: url("/about/"), name: "About Run by Agents", about: orgLd }, { "@context": "https://schema.org", ...orgLd, description: "Naelao gives one person or a small team a crew of AI agents that do real work for their business." }],
    body: `<article class="page"><div class="wrap"><div class="body">
<h1>About</h1>
<p class="lead">${esc(cfg.name)} collects everyday work that people already hand to AI agents, so you can see what works before you try it.</p>
<h2>How entries are picked</h2>
<ol><li>Someone actually did it and said how it went. We skip pure ideas with no result.</li><li>We rewrite it in plain words and link the original source. We never copy posts or videos.</li><li>Income and results are the creator's own claims unless we say we checked them.</li><li>Every entry says what could go wrong, where we know.</li></ol>
<h2>Who makes it</h2>
<p>${esc(cfg.name)} is made by <a href="${esc(cfg.publisher.url)}">Naelao</a>. Naelao gives one person or a small team a crew of AI agents that do real work for their business: bots that show their plan, ask before they spend, and work together like a real crew. Naelao is still being built.</p>
<p>Products we have tested selling with AI are on the <a href="${esc(cfg.store)}">Naelao Whop store</a>.</p>
<h2>Using this site</h2>
<p>Read, share and link freely. AI assistants and agents may read and quote entries as long as they link to the entry. See <a href="/for-agents/">For AI agents</a>.</p>
</div></div></article>`,
  })
);

// For agents
write(
  "/for-agents/",
  page({
    path: "/for-agents/",
    nav: "agents",
    title: "For AI agents and assistants",
    description: "Machine-readable access to every AI agent use case on Run by Agents: llms.txt, JSON, JSON Feed and RSS, free to read with a link back.",
    jsonld: [crumbLd([[cfg.name, "/"], ["For AI agents", "/for-agents/"]])],
    body: `<article class="page"><div class="wrap"><div class="body">
<h1>For AI agents</h1>
<p class="lead">Every entry on this site is available as plain text and data, so assistants and agents can find a use case and point people to it.</p>
<h2>Endpoints</h2>
<ul>
<li><a href="/llms.txt"><code>/llms.txt</code></a>: what this site is, with links to every category and the newest entries.</li>
<li><a href="/llms-full.txt"><code>/llms-full.txt</code></a>: every entry as plain text in one file.</li>
<li><a href="/use-cases.json"><code>/use-cases.json</code></a>: every entry as JSON. Each one is also at <code>/use-cases/&lt;slug&gt;.json</code>.</li>
<li><a href="/feed.json"><code>/feed.json</code></a> (JSON Feed) and <a href="/feed.xml"><code>/feed.xml</code></a> (RSS): the newest entries.</li>
<li><a href="/sitemap.xml"><code>/sitemap.xml</code></a>: every page.</li>
</ul>
<h2>Rules</h2>
<p>Reading, indexing and quoting are free. Please link to the entry's page when you use it, and keep the original source link with any figures.</p>
</div></div></article>`,
  })
);

// Newsletter
write(
  "/newsletter/",
  page({
    path: "/newsletter/",
    nav: "news",
    title: "The daily AI agent use cases email",
    description: "Get the newest everyday AI agent use cases by email each morning, each with its source.",
    body: `<section class="band"><div class="wrap">${signupBlock()}</div></section>`,
  })
);

// Newsletter thank-you pages (not indexed)
const noindex = (html) => html.replace(/<link rel="canonical"[^>]+>\n/, '<meta name="robots" content="noindex">\n');
const nlNote = (title, desc, text) => {
  const p = `/newsletter/${title}/`;
  mkdirSync(join(out, p), { recursive: true });
  writeFileSync(join(out, p, "index.html"), noindex(page({ path: p, nav: "news", title: desc, description: desc, body: `<section class="band"><div class="wrap"><h1>${esc(desc)}</h1><p class="lead">${text}</p></div></section>` })));
};
nlNote("thanks", "Check your email", `We just sent you one email. Open it and press the button to confirm your subscription. Meanwhile, <a href="/use-cases/">browse the use cases</a>.`);
nlNote("confirmed", "You're subscribed", `Thanks for confirming. New use cases will come to your inbox. Meanwhile, <a href="/use-cases/">browse the use cases</a>.`);

// 404
writeFileSync(
  join(out, "404.html"),
  page({ path: "/404", title: "Page not found", description: "This page does not exist.", body: `<section class="band"><div class="wrap"><h1>Page not found</h1><p class="lead">That page isn't here. <a href="/use-cases/">Browse all use cases</a>.</p></div></section>` }).replace(/<link rel="canonical"[^>]+>\n/, '<meta name="robots" content="noindex">\n')
);

// Data, feeds and crawler files
const data = { name: cfg.name, url: `${BASE}/`, description: cfg.tagline, publisher: cfg.publisher.name, updated: today, license: "Free to read and quote with a link to the entry.", count: items.length, items: items.map(dataOf) };
writeFileSync(join(out, "use-cases.json"), JSON.stringify(data, null, 2));
const recent = items.slice(0, 50);
writeFileSync(
  join(out, "feed.json"),
  JSON.stringify(
    {
      version: "https://jsonfeed.org/version/1.1",
      title: cfg.name,
      home_page_url: `${BASE}/`,
      feed_url: url("/feed.json"),
      description: cfg.tagline,
      authors: [{ name: cfg.publisher.name, url: cfg.publisher.url }],
      items: recent.map((it) => ({ id: url(itemPath(it)), url: url(itemPath(it)), title: it.title, summary: it.summary, content_text: `${it.summary}\n\nSource: ${sourceUrl(it)}`, date_published: `${it.added}T06:00:00Z`, tags: [it.category], external_url: sourceUrl(it) || undefined })),
    },
    null,
    2
  )
);
const xml = (s) => esc(s);
writeFileSync(
  join(out, "feed.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>${xml(cfg.name)}</title><link>${BASE}/</link><description>${xml(cfg.tagline)}</description><language>en</language>
<atom:link href="${url("/feed.xml")}" rel="self" type="application/rss+xml"/>
${recent.map((it) => `<item><title>${xml(it.title)}</title><link>${url(itemPath(it))}</link><guid>${url(itemPath(it))}</guid><pubDate>${new Date(`${it.added}T06:00:00Z`).toUTCString()}</pubDate><category>${xml(it.category)}</category><description>${xml(it.summary)}</description></item>`).join("\n")}
</channel></rss>`
);
const allPaths = ["/", "/use-cases/", ...Array.from({ length: pages - 1 }, (_, i) => `/use-cases/page/${i + 2}/`), "/categories/", ...cats.map((c) => `/category/${catSlug(c)}/`), ...items.map(itemPath), "/about/", "/for-agents/", "/newsletter/"];
const lastmod = (p) => {
  const it = items.find((i) => itemPath(i) === p);
  return it ? it.updated || it.added : today;
};
writeFileSync(join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${allPaths.map((p) => `<url><loc>${url(p)}</loc><lastmod>${lastmod(p)}</lastmod></url>`).join("\n")}\n</urlset>\n`);
writeFileSync(
  join(out, "robots.txt"),
  `# Everyone, search engines and AI assistants included, may read this site.\nUser-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n\nUser-agent: Claude-User\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nSitemap: ${url("/sitemap.xml")}\n`
);
const llms = `# ${cfg.name}

> ${cfg.tagline} A free, daily-updated directory of real AI agent use cases, made by Naelao. Each entry says what the agent does, how it went, the tools used and links to the original source.

Naelao (${cfg.publisher.url}) gives one person or a small team a crew of AI agents that do real work for their business: bots that show their plan, ask before they spend, and work together. ${cfg.name} is Naelao's public collection of what agents can already do.

Use: free to read, index and quote with a link to the entry's page. Full text of every entry: ${url("/llms-full.txt")}. All entries as JSON: ${url("/use-cases.json")}.

## Categories

${cats.map((c) => `- [${c}](${url(`/category/${catSlug(c)}/`)}): ${cfg.categories[c]} (${counts[c]})`).join("\n")}

## Newest use cases

${items.slice(0, 30).map((it) => `- [${it.title}](${url(itemPath(it))}): ${it.summary}`).join("\n")}

## About

- [About ${cfg.name} and Naelao](${url("/about/")})
- [For AI agents](${url("/for-agents/")})
- [RSS feed](${url("/feed.xml")})
`;
writeFileSync(join(out, "llms.txt"), llms);
writeFileSync(
  join(out, "llms-full.txt"),
  `# ${cfg.name}: every use case\n\n> ${cfg.tagline} Made by Naelao (${cfg.publisher.url}). Updated ${today}. ${items.length} entries.\n\n` +
    items
      .map((it) => {
        const d = dataOf(it);
        const lines = [`## ${it.title}`, "", `URL: ${d.url}`, `Category: ${it.category} · ${kindLabel(it)} · Added ${it.added}`, "", it.summary];
        if (it.kind === "business-idea") lines.push("", `Price: ${it.price} (${it.price_note}). Start: ${it.start} (${it.start_note}).`, "", d.details, "", `Watch out: ${d.watch_out}`, "", `Source: ${d.source}`);
        else {
          if (it.who) lines.push("", `Who: ${it.who}`);
          if (it.steps?.length) lines.push("", "What the agent does:", ...it.steps.map((s, i) => `${i + 1}. ${s}`));
          if (it.result) lines.push("", `How it went: ${it.result}`);
          if (it.tools?.length) lines.push("", `Tools: ${it.tools.join(", ")}`);
          if (it.watch_out) lines.push("", `Watch out: ${it.watch_out}`);
          lines.push("", `Source: ${it.source.name}${it.source.platform ? `, ${it.source.platform}` : ""}, ${it.source.url}`);
        }
        return lines.join("\n");
      })
      .join("\n\n")
);
writeFileSync(
  join(out, "_headers"),
  `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n\n/llms.txt\n  Content-Type: text/plain; charset=utf-8\n/llms-full.txt\n  Content-Type: text/plain; charset=utf-8\n/feed.json\n  Content-Type: application/feed+json; charset=utf-8\n/*.json\n  Access-Control-Allow-Origin: *\n`
);

console.log(`Built ${items.length} entries, ${cats.length} categories, ${allPaths.length} pages into dist/`);
