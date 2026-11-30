#!/usr/bin/env bash
# Deploy the Agents worker with its workflow build pin.
# AgentTaskWorkflow refuses to run (agent_task_workflow_build_pin_required) unless the worker has
# WORKFLOW_BUILD_ID = sha256 of the exact deployment bundle (see infra/scripts/pin-workflow-build.mjs).
# Vars are not part of the code bundle, so: bundle with --dry-run, hash it, then deploy the same
# code with --var WORKFLOW_BUILD_ID. Requires a running Docker daemon (container image build).
# Usage: deploy-agents.sh <staging|production>
set -euo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
case "$ENVIRONMENT" in staging|production) ;; *) echo "environment must be staging or production" >&2; exit 2 ;; esac
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
docker info >/dev/null
node "$ROOT/scripts/stage-agent-container-deps.mjs"
cd "$ROOT/workers/agents"
npx wrangler deploy --env "$ENVIRONMENT" --dry-run --outdir "$OUT" >/dev/null
BUILD_ID="$(sha256sum "$OUT/index.js" | cut -d' ' -f1)"
echo "WORKFLOW_BUILD_ID=$BUILD_ID"
npx wrangler deploy --env "$ENVIRONMENT" --var "WORKFLOW_BUILD_ID:$BUILD_ID"
