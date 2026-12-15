#!/usr/bin/env bash
# Deploy one Worker after the deploy preflight (NQA04, spec 6.3).
# Usage: deploy-worker.sh <worker> <staging|production> [extra wrangler args]
# Runs `deploy-preflight.mjs --deploy` (static + live, read-only) and only then `wrangler deploy --env`.
# agents is redirected to deploy-agents.sh (WORKFLOW_BUILD_ID pin, D-008).
# NAELAO_SKIP_PREFLIGHT=1 skips the preflight; this is logged loudly and should only be used to
# recover from a preflight defect, never routinely.
set -euo pipefail
WORKER="${1:?worker name (workers/<name>)}"
ENVIRONMENT="${2:?environment: staging|production}"
shift 2
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$ROOT/workers/$WORKER/wrangler.toml" ] || { echo "unknown worker: $WORKER" >&2; exit 2; }
if [ "$WORKER" = "agents" ]; then
  echo "agents must be deployed with infra/scripts/deploy-agents.sh (WORKFLOW_BUILD_ID pin); delegating." >&2
  exec "$ROOT/infra/scripts/deploy-agents.sh" "$ENVIRONMENT"
fi
if [ "${NAELAO_SKIP_PREFLIGHT:-}" = "1" ]; then
  echo "WARNING: NAELAO_SKIP_PREFLIGHT=1 set; deploy preflight SKIPPED for $WORKER/$ENVIRONMENT at $(date -u +%FT%TZ) by ${USER:-unknown}" >&2
else
  node "$ROOT/infra/scripts/deploy-preflight.mjs" --env "$ENVIRONMENT" --worker "$WORKER" --deploy
fi
cd "$ROOT/workers/$WORKER"
exec npx wrangler deploy --env "$ENVIRONMENT" "$@"
