#!/usr/bin/env bash
# Deploy every launch Worker to one environment, in dependency-safe order.
# Each Worker goes through infra/scripts/deploy-worker.sh (live read-only preflight, then
# `wrangler deploy --env`); agents is delegated to deploy-agents.sh (WORKFLOW_BUILD_ID pin).
# Semantics (spec D21.M4.1, Ruling R-D21-4): stop at the first failed Worker (set -e), then roll back
# every Worker this run already deployed, newest first, through rollback-worker.sh. A failed rollback
# is reported and the remaining rollbacks still run. The script exits 1 whenever a Worker failed.
# Usage: deploy-all-workers.sh <staging|production>
# Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and a running Docker daemon (agents image).
# NAELAO_DEPLOY_WORKER and NAELAO_ROLLBACK_WORKER override the per-Worker scripts (tests only).
set -Eeuo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
DEPLOY_WORKER="${NAELAO_DEPLOY_WORKER:-$ROOT/infra/scripts/deploy-worker.sh}"
ROLLBACK_WORKER="${NAELAO_ROLLBACK_WORKER:-$ROOT/infra/scripts/rollback-worker.sh}"
# analytics first: it hosts the internal token nonce store the others bind. Then email: agentport and agents bind it as a service. artifact before agents (service cycle).
WORKERS=(analytics email ws-gateway portal-router agentport spaces billing credentials notifications
         knowledge browser mcp-hub sandboxes eval marketplace auth provisioner workflows router artifact agents)
deployed=()

rollback_deployed() {
  local rollback_failed=() i w
  echo "Rolling back ${#deployed[@]} deployed worker(s) to $ENVIRONMENT, newest first: ${deployed[*]:-none}" >&2
  for (( i=${#deployed[@]}-1; i>=0; i-- )); do
    w="${deployed[$i]}"
    echo "::group::rollback $w ($ENVIRONMENT)"
    if "$ROLLBACK_WORKER" "$w" "$ENVIRONMENT"; then echo "rolled back $w"; else echo "Rollback failed: $w" >&2; rollback_failed+=("$w"); fi
    echo "::endgroup::"
  done
  if [ ${#rollback_failed[@]} -gt 0 ]; then
    echo "Workers needing manual rollback: ${rollback_failed[*]}" >&2
  fi
}

failed_worker=""
for w in "${WORKERS[@]}"; do
  echo "::group::deploy $w ($ENVIRONMENT)"
  if "$DEPLOY_WORKER" "$w" "$ENVIRONMENT"; then
    echo "deployed $w"
    deployed+=("$w")
    echo "::endgroup::"
  else
    echo "::endgroup::"
    failed_worker="$w"
    echo "FAILED $w" >&2
    break
  fi
done

if [ -n "$failed_worker" ]; then
  echo "Failed workers: $failed_worker" >&2
  rollback_deployed
  exit 1
fi
echo "All ${#WORKERS[@]} workers deployed to $ENVIRONMENT"
