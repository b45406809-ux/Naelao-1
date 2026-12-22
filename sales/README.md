# Sales sprint pipeline (Nov 29 – Dec 5, 2026)

- `prospects.template.csv` — columns. Copy to `prospects.csv` (gitignored: holds personal data).
- `score.mjs` — `node sales/score.mjs [--top N]`: scores with the rubric (revenue 20, documented
  problem 20, urgent 15, can afford 15, solvable in a week 15, reachable 10, recurring 5),
  removes duplicates by company/source URL, sorts, and prints the funnel. Focus on 80+.
- `prompts/research.md` — give to Claude Code / Codex to find 40–60 prospects per run.
- `prompts/draft-outreach.md` — drafts messages to `drafts/` for human review.
- `prompts/daily-report.md` — nightly funnel report to `reports/`.

Statuses: new → drafted → approved → sent → replied → call → proposal → won / lost / skip.
Agents research and draft only. A human approves and sends every message.

## Personal restaurant demos (`restaurant-demo/`)

- `public/make.html` builds a prospect link. Paste a prep pack JSON (kept outside the repo) to add
  the restaurant's hours, address, full menu, FAQ, currency, booking system and value-panel numbers.
- That data travels only inside the link, in the `d` parameter (deflate-raw JSON, base64url, see
  `public/pack.js`); nothing about the prospect is stored in the repo or on the server.
- `node sales/restaurant-demo/tools/links.mjs <pack.json>... [--opts opts.json]` prints the same
  links locally. Live answers keep the Worker's caps in `worker/wrangler.toml`.

## Law firm intake demo (`lawfirm-demo/`)

- A scripted, fictional after-hours intake demo for a family law firm (2026-12-22), deployed by
  `.github/workflows/lawfirm-demo-pages.yml` to the Pages project `naelao-lawfirm-demo`
  (naelao-lawfirm-demo.pages.dev). No Worker, no model calls.
- "Play the night" runs three enquiries (urgent custody, an out-of-scope tenancy question that is
  referred, a time-sensitive will) onto the team's intake board. Visitors can also type questions;
  answers come from keyword matching and never give legal advice.
- Personalise with `?firm=&short=&lawyer=&fee=`, for example
  `?firm=Smith%20Family%20Law&lawyer=Jane%20Smith&fee=%24200`.
