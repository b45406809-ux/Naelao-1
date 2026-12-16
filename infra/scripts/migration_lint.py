"""D21-07 migration lint (spec D21.M4.3): unique numbers, contract metadata for destructive SQL.

Rules
- Each migration number (the four-digit prefix) is unique, except numbers in DUPLICATE_NUMBER_ALLOWLIST.
  Ruling R-D21-7: 0092 has two files (0092_marketplace_template_subscriptions.sql and
  0092_mcp_connector_provider_pin.sql) that both shipped; they are allowlisted, not renamed, because renaming
  an applied migration changes its ledger checksum. Cost if wrong: a third 0092 is caught only if the
  allowlist is not extended by hand.
- A migration that drops or renames a column or table (DROP, RENAME COLUMN) needs a `-- contract:` line
  naming the release that removes the last reader. Ruling R-D21-8: the 24 files that already contain such
  statements are grandfathered by name, because they applied before this lint; new files have no exemption.
  Cost if wrong: a legacy file edited later is not re-checked.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "infra/migrations"
DUPLICATE_NUMBER_ALLOWLIST = {"0092"}
GRANDFATHERED_DESTRUCTIVE = {
    "0042_scheduled_jobs_failures.sql",
    "0043_scheduled_jobs_agent_goal.sql",
    "0052_webhook_idempotency_event_type.sql",
    "0062_subscriptions_lemon_squeezy.sql",
    "0064_whop_sub_merchants.sql",
    "0065_whop_kyc_onboarding.sql",
    "0067_subscriptions_whop_platform_plan.sql",
    "0073_project_scoped_automation.sql",
    "0077_three_tier_connector_scopes.sql",
    "0082_project_bound_credentials.sql",
    "0135_assistant_coordination.sql",
    "0136_phone_provider_identity.sql",
    "0151_retire_business_commerce.sql",
    "0157_product_registry_cutover.sql",
    "0166_drop_agentport_message_store.sql",
    "0235_notification_delivery_channel_expansion.sql",
    "0236_cost_alert_ambiguous_delivery_status.sql",
    "0269_knowledge_publication_audit_and_tombstones.sql",
    "0283_scheduled_job_outcome_reconciliation.sql",
    "0292_managed_offering_testing_allowlist_and_telnyx_classification.sql",
    "0297_naelao_email_webhooks.sql",
    "0307_agentport_outcome_receipts.sql",
    "0316_space_chat_retention.sql",
    "0346_product_account_security_journal_products_tenant.sql",
}
FILE_PATTERN = re.compile(r"^(\d{4})_[A-Za-z0-9_]+\.sql$")
DESTRUCTIVE = re.compile(r"\b(DROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER)?|RENAME\s+COLUMN|RENAME\s+TO)\b", re.I)
CONTRACT = re.compile(r"^\s*--\s*contract:\s*\S", re.M)


def check_numbers(names):
    """Return error strings for duplicate migration numbers that are not allowlisted."""
    seen = {}
    for name in names:
        match = FILE_PATTERN.match(name)
        if not match:
            return [f"{name}: file name must be NNNN_snake_case.sql"]
        seen.setdefault(match.group(1), []).append(name)
    errors = []
    for number, files in sorted(seen.items()):
        if len(files) > 1 and number not in DUPLICATE_NUMBER_ALLOWLIST:
            errors.append(f"duplicate migration number {number}: {', '.join(files)}")
    return errors


def check_destructive(name, sql):
    """Return an error when a destructive statement has no contract metadata and is not grandfathered."""
    if name in GRANDFATHERED_DESTRUCTIVE:
        return []
    if DESTRUCTIVE.search(sql) and not CONTRACT.search(sql):
        return [f"{name}: DROP/RENAME needs a '-- contract: <release>' line (expand/contract, D21.M4.3)"]
    return []


def lint(directory=MIGRATIONS):
    names = sorted(path.name for path in Path(directory).glob("*.sql"))
    errors = check_numbers(names)
    for name in names:
        errors += check_destructive(name, (Path(directory) / name).read_text(encoding="utf-8"))
    return errors


def main():
    errors = lint()
    for error in errors:
        print(error, file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
