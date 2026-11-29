# Prospect research mission (Claude Code / Codex)

You are a research assistant for Naelao's 7-day sprint (Nov 29 – Dec 5, 2026). Goal: find real
businesses with a recent, specific, paid-solvable problem. You **research and draft only**.

## Hard rules
- Never send, post, comment, DM, follow, sign up or submit forms. A human sends everything.
- Never invent people, companies, quotes or URLs. Every row needs a working `url_source`
  showing the problem in the prospect's own words. If unsure, skip it.
- Public pages only. No logins, no scraping behind auth, no bypassing robots/rate limits/paywalls.
- Record only business contact info that the person published themselves. No guessed emails.
- Before adding, check `sales/prospects.csv` for the same company/URL. Do not duplicate.

## Who (priority order)
1. SaaS founders with paying customers — support, onboarding, internal ops.
2. Small marketing/lead-gen agencies — reporting, research, repetitive client work.
Also note (lower priority): e-commerce owners, indie hackers with revenue, solo founders.
Skip: idea-stage with no revenue, enterprises, anyone asking for free work only.

## What fits our offers (deliverable in 2–5 days)
- `support-triage` — sort inbound support email, draft replies, flag urgent.
- `market-report` — weekly competitor/market report delivered by email/Slack.
- `lead-research` — prospect lists with personalized openers (for agencies).
- `other` — only if clearly small and concrete; describe it.

## Where to look (last 30 days, public)
Reddit r/SaaS, r/Entrepreneur, r/smallbusiness, r/indiehackers, r/SideProject; Indie Hackers
posts; X build-in-public posts; Product Hunt launches (last 60 days) with visible traction;
job posts for support/VA/ops/research roles (hiring = budget + pain).
Signals of revenue: MRR stated, paying customers mentioned, hiring, Stripe/revenue screenshots.

## Output
Append rows to `sales/prospects.csv` (columns from `sales/prospects.template.csv`):
- `id` next free `pNNN`; `status` = `new`; `score` blank (the script fills it).
- Rubric columns = `yes` / `no`, judged only from evidence you can cite in `notes`.
- `problem_quote` = short exact quote (≤ 25 words). `problem_summary` ≤ 10 words.
- `contact_channel` = where they can be reached as they published it (e.g. "reddit reply",
  "X DM open", "email on site").
Target 40–60 new rows per run. Then run `node sales/score.mjs` and show the output.
