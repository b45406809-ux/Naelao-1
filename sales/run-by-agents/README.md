# Run by Agents (agentusecases.naelao.com)

A static directory of everyday AI agent use cases, made by Naelao. `build.mjs` (plain Node, no
dependencies) turns `content/**/*.json` into `dist/`: a page per entry, category pages, an index,
About, For AI agents and Daily email pages, `sitemap.xml`, `robots.txt`, `llms.txt`,
`llms-full.txt`, `feed.xml`, `feed.json`, `use-cases.json` and one JSON file per entry, with
schema.org data on every page. The look follows the Naelao sign-in page (`apps/shell/src/app/live-auth.css`).

    node sales/run-by-agents/build.mjs

Deployed to Cloudflare Pages project `run-by-agents` by `.github/workflows/run-by-agents-pages.yml`
on push to `Mcbt5s-Backup-2`. Every public change is owner-gated: merge to that branch only after
the owner's yes. The custom domain is attached by the hand-run workflow `run-by-agents-domain.yml`.

## Adding entries

- `content/business-ideas/<slug>.json`: long business write-ups (the original Run by Agents ideas).
- `content/use-cases/<slug>.json`: short everyday use cases, the daily batch.

Use-case fields: `slug` (lowercase-dashes, unique), `title`, `category` (a key of
`site.config.json` categories), `added` (YYYY-MM-DD), `seq` (order within a day, higher first),
`agent`, `summary` (2 sentences, the result first), `who`, `steps` (3-5), `result` (numbers
as the source states them), `tools`, `prompt` (our own wording), `watch_out`, and
`source` `{name, platform, url, date?}`. The build fails on a missing field, a duplicate slug,
an unknown category or a use case without a source link.

Rules: write every entry in our own words, never copy a post or video; one entry per real
result someone reported; keep the source link; say what could go wrong; income and results are
the source's claims unless checked.

## Newsletter

Set `newsletter.formAction` (and `emailField`) in `site.config.json` to a provider's embed form
action to show the sign-up form; empty shows an RSS link instead.
