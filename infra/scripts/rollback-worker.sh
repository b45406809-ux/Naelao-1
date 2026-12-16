#!/usr/bin/env bash
# Roll one Worker back to its previous deployment (used by deploy-all-workers.sh after a failed run).
# Usage: rollback-worker.sh <worker> <staging|production>
# Runs `wrangler rollback --env` in the Worker directory, which restores the deployment that was live
# before the last `wrangler deploy`. agents is not rolled back here: deploy-agents.sh pins a build id
# and the previous image has to be redeployed by hand, so the script refuses (exit 3) and the caller
# reports it as needing manual rollback.
set -euo pipefail
WORKER="${1:?worker name (workers/<name>)}"
ENVIRONMENT="${2:?environment: staging|production}"
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$ROOT/workers/$WORKER/wrangler.toml" ] || { echo "unknown worker: $WORKER" >&2; exit 2; }
if [ "$WORKER" = "agents" ]; then
  echo "agents has no automatic rollback; redeploy the previous build with deploy-agents.sh" >&2
  exit 3
fi
cd "$ROOT/workers/$WORKER"
exec npx wrangler rollback --env "$ENVIRONMENT" --yes --message "deploy-all-workers rollback ($ENVIRONMENT)"
