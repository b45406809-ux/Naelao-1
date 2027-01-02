#!/usr/bin/env bash
# Build (next-on-pages) and deploy the shell and dashboard Pages projects for one environment.
# Usage: deploy-frontends.sh <staging|production>   Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
pnpm turbo run build --filter='@naelao/shell^...' --filter='@naelao/dashboard^...'
if [ "$ENVIRONMENT" = staging ]; then
  API=https://naelao-router-staging.crzzphillip.workers.dev
  SHELL_URL=https://naelao-shell-staging.pages.dev; DASH_URL=https://naelao-dashboard-staging.pages.dev; WS=""
  SP=naelao-shell-staging; DP=naelao-dashboard-staging
  # D01.W6 cookie sessions: staging only until the owner approves production.
  COOKIES=true
  # Part 33 partner program: the Clients panel is built into the staging shell only.
  PARTNERS=true
  # The voice privacy page: staging only until the owner approves it for production.
  VOICE_PRIVACY=1
elif [ "$ENVIRONMENT" = production ]; then
  API=https://api.naelao.com
  SHELL_URL=https://app.naelao.com; DASH_URL=https://dash.naelao.com; WS=wss://ws.naelao.com
  SP=naelao-shell; DP=naelao-dashboard
  COOKIES=""
  PARTNERS=""
  VOICE_PRIVACY=""
else echo "environment must be staging or production" >&2; exit 2; fi
# D12.M8: the website chat script that owners paste into their own site is served by the shell.
pnpm --filter @naelao/widget build
mkdir -p apps/shell/public/widget && cp apps/widget/dist/naelao-chat.js apps/shell/public/widget/naelao-chat.js
(cd apps/shell && env NEXT_PUBLIC_API_URL=$API NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG=naelao NEXT_PUBLIC_DASHBOARD_URL=$DASH_URL ${COOKIES:+NEXT_PUBLIC_COOKIE_SESSIONS=$COOKIES} ${PARTNERS:+NEXT_PUBLIC_PARTNER_CLIENTS=$PARTNERS} ${VOICE_PRIVACY:+NEXT_PUBLIC_VOICE_PRIVACY=$VOICE_PRIVACY} \
  NEXT_PUBLIC_PRODUCT_SHELL_URL=$SHELL_URL ${WS:+NEXT_PUBLIC_WS_GATEWAY_URL=$WS} npx next-on-pages \
  && npx wrangler pages deploy .vercel/output/static --project-name=$SP --branch=main)
(cd apps/dashboard && env NEXT_PUBLIC_API_URL=$API NEXT_PUBLIC_DASHBOARD_URL=$DASH_URL ${COOKIES:+NEXT_PUBLIC_COOKIE_SESSIONS=$COOKIES} NEXT_PUBLIC_PRODUCT_SHELL_URL=$SHELL_URL \
  ${WS:+NEXT_PUBLIC_WS_GATEWAY_URL=$WS} npx next-on-pages \
  && npx wrangler pages deploy .vercel/output/static --project-name=$DP --branch=main)
