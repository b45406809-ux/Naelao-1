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
