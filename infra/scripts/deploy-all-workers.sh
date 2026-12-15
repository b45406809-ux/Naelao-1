#!/usr/bin/env bash
# Deploy every launch Worker to one environment, in dependency-safe order.
# Each Worker goes through infra/scripts/deploy-worker.sh (live read-only preflight, then
# `wrangler deploy --env`); agents is delegated to deploy-agents.sh (WORKFLOW_BUILD_ID pin).
# Usage: deploy-all-workers.sh <staging|production>
# Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and a running Docker daemon (agents image).
set -uo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
# email first: agentport and agents bind it as a service. artifact before agents (service cycle).
WORKERS=(email ws-gateway analytics portal-router agentport spaces billing credentials notifications
         knowledge browser mcp-hub sandboxes eval marketplace auth provisioner workflows router artifact agents)
failed=()
for w in "${WORKERS[@]}"; do
  echo "::group::deploy $w ($ENVIRONMENT)"
  if infra/scripts/deploy-worker.sh "$w" "$ENVIRONMENT"; then echo "deployed $w"; else echo "FAILED $w"; failed+=("$w"); fi
  echo "::endgroup::"
done
if [ ${#failed[@]} -gt 0 ]; then echo "Failed workers: ${failed[*]}" >&2; exit 1; fi
echo "All ${#WORKERS[@]} workers deployed to $ENVIRONMENT"
