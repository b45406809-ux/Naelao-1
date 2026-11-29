#!/usr/bin/env bash
# Seed (idempotently) the default Product row that the shell serves at `/`.
# Product creation through the API is retired (POST /spaces returns 410) and ensureLaunchpad only
# creates slug `launchpad`, so a `naelao` Product is a registry row mirroring ensureLaunchpad
# (workers/spaces/src/launchpad-bootstrap.ts): products(id, tenant_id, spacetype_id='launchpad',
# name, product_slug, status='active', config_json='{}').
# Usage: seed_default_product.sh <staging|production> <owner-email> [slug] [name]
# The owner must already exist (POST /v1/auth/register); their org becomes the product tenant.
# Production writes need separate owner authorization; this script refuses without CONFIRM_PRODUCTION=yes.
set -euo pipefail
ENVIRONMENT="${1:?environment: staging|production}"
OWNER_EMAIL="${2:?owner email}"
SLUG="${3:-naelao}"
NAME="${4:-Naelao}"
[[ "$SLUG" =~ ^[a-z0-9][a-z0-9-]{1,38}$ ]] || { echo "invalid slug" >&2; exit 2; }
[[ "$OWNER_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "invalid email" >&2; exit 2; }
[[ "$NAME" =~ ^[A-Za-z0-9\ ._-]{1,60}$ ]] || { echo "invalid name" >&2; exit 2; }
case "$ENVIRONMENT" in
  staging|production) ;;
  *) echo "environment must be staging or production" >&2; exit 2 ;;
esac
if [[ "$ENVIRONMENT" == production && "${CONFIRM_PRODUCTION:-}" != yes ]]; then
  echo "refusing production without CONFIRM_PRODUCTION=yes (needs owner authorization)" >&2; exit 2
fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB="naelao-platform-$ENVIRONMENT"
run() { npx wrangler d1 execute "$DB" --remote --env "$ENVIRONMENT" --config "$ROOT/workers/spaces/wrangler.toml" --json --command "$1"; }

# Tenant = the owner's active org (same check as ensureLaunchpad: orgs.status='active').
TENANT="$(run "SELECT o.id FROM users u JOIN orgs o ON o.id = u.org_id WHERE lower(u.email) = lower('$OWNER_EMAIL') AND o.status = 'active' LIMIT 1" \
  | python3 -c 'import json,sys; r=json.load(sys.stdin)[0]["results"]; print(r[0]["id"] if r else "")')"
[[ -n "$TENANT" ]] || { echo "no active org for $OWNER_EMAIL; register the owner first" >&2; exit 1; }

ID="$(python3 -c 'import uuid; print(uuid.uuid4())')"
NOW="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
run "INSERT INTO products (id, tenant_id, spacetype_id, name, product_slug, status, config_json, created_at, updated_at) VALUES ('$ID', '$TENANT', 'launchpad', '$NAME', '$SLUG', 'active', '{}', '$NOW', '$NOW') ON CONFLICT(product_slug) DO NOTHING" >/dev/null
run "SELECT id, tenant_id, spacetype_id, product_slug, status FROM products WHERE product_slug = '$SLUG'"
