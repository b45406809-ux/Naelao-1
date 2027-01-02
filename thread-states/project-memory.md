# naelao project memory (copied 2027-01-02)

Copy of the naelao Claude project's memory file, so a new project starts with the same rules and decisions. Other topic files it names (staging-live-checks.md, master-spec-status.md, pricing.md, model-lists.md, night-learning.md, own-openrouter-key.md and others) are in that project's memory and were not copied.

- Goal: finish implementing the master spec (`docs/specs/naelao-master-spec.md`). Repository https://github.com/b45406809-ux/Naelao-1, default branch `Mcbt5s-Backup-2`.

## User's standing rules
- Staging only, never production; no production until everything is done on staging, so version tags must not deploy it, and no live payments. Buy nothing. Never ask for secrets in chat.
- Test emails and test spending within their OpenRouter balance are approved. Keep live tests small; ask before a full benchmark on that key.
- Commit and push after every step; never mark partial items done; skip items that need the user and do the others; no deploy while one of their test runs is going, ask first; short, plain replies.
- Staging deploys are allowed, one at a time (the coordinator hands out turns). Threads keep doing other work while waiting for staging.
- All threads use Sonnet 5.6, not Opus (2026-12-30). On 2027-01-02 the user asked for Haiku models just to commit and push, because usage was low.
- 2026-12-31: tools that aren't sensitive are auto-approved (read-only); sending, paying, changing and deleting still ask. They dislike extra approvals.
- 2026-12-31: AI models go through OpenRouter only, never Cloudflare's models.
- In tests, use free OpenRouter models where a test doesn't need many tool calls, rotate when rate limited; paid is fine for the model being tested. Made-up data only on free models; never swap the model being measured.
- 2027-01-01: everything added or changed is tested, benchmarked and optimised, with before and after numbers.
- Gmail tests run on the old Gmail connected to a staging test account; don't ask the user to run them, never take the password.
- Don't ask about: the website chat retest until they say their network is stable; an Outlook address (they have none); the Whop template, which comes last.

## Decisions
- Naelao is the layer, like Whop plus Grok Bot, not like Polsia or NanoCorp. Businesses are templates and extensions; don't copy Whop's features into the core. Not open source.
- Whop is the payment system. Plans: Free $0, Growth $29, Business $99 with 300 / 1,500 / 6,000 credits, plus top-ups; template sales separate with a 10% cut; no Naelao fee on store sales (2027-01-01).
- Spec parts: 26 agent infrastructure dashboard (idea), 27 X accounts, 28 shared Spaces, 29 data leak protection, 30 replay and audit log, 31 voice, 32 Deep Solve, 33 partner program, 35 bot files, 36 business tools on the SDK, 38 schedule notes.
- Part 28: a Space bot per person; the admin's bot leads through a Space blackboard with permissions; personal accounts never used in shared chats; business-account sends approved by whoever shared it or an admin; 1/3/10 accounts per app on Free/Growth/Business; the admin's bot can't read others' private chats or approve for them; a "public" project is open to the Space only.
- Part 30: run details kept 30 d / 90 d / 1 y, audit log 90 d / 1 y / 3 y; admins can't read private chats; replay only shows the past; all plans get replay, search and export.
- Part 31: voice model is the planner during a call, GPT Realtime 2.1 Mini first; approve by tap only; app calls before phone; cost plus 30%. Live speech-to-speech default, speech-to-text backup.
- Part 32 Deep Solve: Growth and Business only (Growth 6 / 30 / 2 levels, Business 15 / 150 / 3). Stays OFF, staging only, not sold (2027-01-01 17:30). Ordinary chats keep the canvas tab.
- Part 33 partner program: experts run templates as their own AI company; sell first to AI agencies and consultants in the USA, then experts, then influencers. The user sends Whop a question themselves.
- Own model keys: only an OpenRouter key; no credits charged for the model; Growth and Business; no silent fallback.
- Nightly learning that writes and tests skills with undo; no model training. GPU autoresearch not agreed.
- Workers: ready-made first; otherwise the planner builds one by setting only tools and extra instructions. Cheap model pools per plan; lists approved 2027-01-01 18:40 (model-lists.md). Chat models only on hosts that don't store or train. Voice keeps today's models; privacy page says some voice services store content (user sees wording first).
- Cloud desktop: ask once per task, again only before typing, submitting, sending, signing in, paying or deleting.
- Bot instructions per role; people outside the Space are "guests".
- Approval emails on by default, switchable, only when something waits a few minutes, grouped.
- Monthly cost-report budget $35 to $45 (warn at $35).
- Try ScaleDown models (OpenRouter) for email extraction, tool choice and memory; not in the product yet.

## Open with the user
- Wave 7: keyboard and screen-reader check; setup jobs (GitHub reviewer on `sites-production`, contact form Turnstile and bot, test login).
- A Claude or ChatGPT export file; web push keys as GitHub secrets; a native speaker's check of translations; which countries for phone calls; first service template; second Google account; phone notification check; someone to open emailed links (sign-up, invite).
- Public forms need Turnstile: Edit added to the staging Cloudflare token (dashboard, My Profile, API Tokens).
- GAIA benchmark needs the user to accept its terms.
