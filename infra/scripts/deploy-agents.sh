#!/usr/bin/env bash
# Deploy the Agents worker with its workflow build pin.
# AgentTaskWorkflow refuses to run (agent_task_workflow_build_pin_required) unless the worker has
# WORKFLOW_BUILD_ID = sha256 of the exact deployment bundle (see infra/scripts/pin-workflow-build.mjs).
# Vars are not part of the code bundle, so: bundle with --dry-run, hash it, then deploy the same
# code with --var WORKFLOW_BUILD_ID. Requires a running Docker daemon (container image build).
# Usage: deploy-agents.sh <staging|production> [extra wrangler deploy args, e.g. --var KEY:VALUE]
set -euo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
shift
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
# NQA04 deploy preflight (spec 6.3). NAELAO_DEPLOY_VIA marks this as the sanctioned agents entrypoint (D-008).
# NAELAO_SKIP_PREFLIGHT=1 is the only bypass and is logged.
if [ "${NAELAO_SKIP_PREFLIGHT:-}" = "1" ]; then
  echo "WARNING: NAELAO_SKIP_PREFLIGHT=1 set; deploy preflight SKIPPED for agents/$ENVIRONMENT at $(date -u +%FT%TZ) by ${USER:-unknown}" >&2
else
  NAELAO_DEPLOY_VIA=deploy-agents.sh node "$ROOT/infra/scripts/deploy-preflight.mjs" --env "$ENVIRONMENT" --worker agents --deploy
fi
docker info >/dev/null
node "$ROOT/scripts/stage-agent-container-deps.mjs"
cd "$ROOT/workers/agents"
npx wrangler deploy --env "$ENVIRONMENT" --dry-run --outdir "$OUT" >/dev/null
BUILD_ID="$(sha256sum "$OUT/index.js" | cut -d' ' -f1)"
echo "WORKFLOW_BUILD_ID=$BUILD_ID"
npx wrangler deploy --env "$ENVIRONMENT" --var "WORKFLOW_BUILD_ID:$BUILD_ID" "$@"
