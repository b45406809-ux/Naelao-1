"""D21-09: monthly cost receipts per bot and per resource, with an owner-budget exit code.

Read-only: it reads files and calls nothing. The inputs are
- a usage_events export: a JSON array of rows, or the output of `wrangler d1 execute ... --json`, for example
  SELECT id,event_type,quantity,recorded_at,project_id,provider,model_id,connector_provider,
         provider_cost_micros,charge_micros,seed_batch_id FROM usage_events WHERE recorded_at LIKE '2026-12%'
- optionally --cloudflare-usage (per bot, the shape cloudflare_cost_estimate.py takes) or --cloudflare-account
  (the whole account's month, from cloudflare_usage_collect.py), with --prices (infra/release/cloudflare-prices.json).
  Account usage subtracts the monthly allowances and adds the plan fee. infra_credits rows are then left out: they
  are what Naelao charged for the same compute, not money paid.

A bot is a project (project_id). Owner cost of an event is provider_cost_micros, or charge_micros when the provider
cost was not recorded (counted in charge_fallback_events). BYOK events cost the owner nothing. An event with neither
amount is priced at the month's average rate for the same type and model (estimated_events); with no priced peer it
is counted in unpriced_events and makes the total a lower bound.

The monthly budget and warning line default to infra/release/owner-budget.json (--budget-usd / --warn-usd override).
The budget only warns; it stops and charges nothing. The total covers only what is in the inputs; `not_counted`
names the spend it cannot see.

Exit code: 0 within budget (stderr warns from the warning line), 1 budget exceeded, 2 bad input.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import cloudflare_cost_estimate as estimator

UNATTRIBUTED = "(unattributed)"
BUDGET_FILE = Path(__file__).resolve().parents[1] / "release" / "owner-budget.json"
CF_ACCOUNT = "(cloudflare account)"
NOT_COUNTED = [
    "OpenRouter calls made outside the product (tests and evaluations that call it directly)",
    "paid services that record no usage_events, such as web search",
]
CF_NOT_COUNTED = [
    "Cloudflare Email Sending, Images, Calls, Workflows steps and storage, Workers Logs and zone plans",
]


def load_rows(export: Any) -> list[dict[str, Any]]:
    if isinstance(export, list) and export and all(isinstance(item, dict) and "results" in item for item in export):
        if any(item.get("success") is False or not isinstance(item["results"], list) for item in export):
            raise ValueError("the D1 export reports a failed query")
        export = [row for item in export for row in item["results"]]
    if not isinstance(export, list) or any(not isinstance(row, dict) for row in export):
        raise ValueError("usage_events export must be a JSON array of rows or `wrangler d1 execute --json` output")
    return export


def _micros(row: dict[str, Any], field: str) -> int | None:
    value = row.get(field)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"row {row.get('id')}: {field} must be a non-negative integer")
    return value


def _resource(row: dict[str, Any]) -> str:
    kind = row["event_type"]
    detail = "/".join(str(row[k]) for k in ("provider", "model_id") if row.get(k)) or row.get("connector_provider")
    return f"{kind}:{detail}" if detail else kind


def build(rows: list[dict[str, Any]], *, month: str | None = None, cf_usage: dict[str, Any] | None = None,
          prices: dict[str, Any] | None = None, budget_usd: float | None = None,
          warn_usd: float | None = None, cf_account: dict[str, Any] | None = None) -> dict[str, Any]:
    for value in (budget_usd, warn_usd):
        if value is not None and not (math.isfinite(value) and value >= 0):
            raise ValueError("budget must be a non-negative number")
    if (cf_usage is not None or cf_account is not None) and prices is None:
        raise ValueError("Cloudflare usage needs a price table (--prices)")

    by_bot: dict[str, float] = {}
    by_resource: dict[str, float] = {}
    counts = {"events": 0, "charge_fallback_events": 0, "unpriced_events": 0, "byok_events": 0,
              "seed_events_skipped": 0, "duplicate_events_skipped": 0, "estimated_events": 0,
              "internal_charge_events_skipped": 0}
    unpriced: list[tuple[str, str, tuple[str, Any], float]] = []
    rates: dict[tuple[str, Any], list[float]] = {}
    seen: set[str] = set()
    months: set[str] = set()

    def add(bot: str, resource: str, usd: float) -> None:
        by_bot[bot] = by_bot.get(bot, 0.0) + usd
        by_resource[resource] = by_resource.get(resource, 0.0) + usd

    for row in rows:
        if any(not row.get(field) for field in ("id", "event_type", "recorded_at")):
            raise ValueError("every row needs id, event_type and recorded_at")
        row_month = str(row["recorded_at"])[:7]
        if month is not None and row_month != month:
            continue
        if row["id"] in seen:
            counts["duplicate_events_skipped"] += 1
            continue
        seen.add(row["id"])
        if row.get("seed_batch_id"):
            counts["seed_events_skipped"] += 1
            continue
        months.add(row_month)
        if cf_account is not None and row["event_type"] == "infra_credits":
            counts["internal_charge_events_skipped"] += 1
            continue
        counts["events"] += 1
        micros = 0
        if str(row["event_type"]).endswith("_byok"):
            counts["byok_events"] += 1
        else:
            provider_cost, charge = _micros(row, "provider_cost_micros"), _micros(row, "charge_micros")
            if provider_cost is not None:
                micros = provider_cost
            elif charge is not None:
                micros = charge
                counts["charge_fallback_events"] += 1
            else:
                quantity = float(row.get("quantity") or 0)
                unpriced.append((str(row.get("project_id") or UNATTRIBUTED), _resource(row),
                                 (row["event_type"], row.get("model_id")), quantity))
                continue
            if row.get("quantity"):
                rate = rates.setdefault((row["event_type"], row.get("model_id")), [0.0, 0.0])
                rate[0] += micros
                rate[1] += float(row["quantity"])
        add(str(row.get("project_id") or UNATTRIBUTED), _resource(row), micros / 1_000_000)

    for bot, resource, key, quantity in unpriced:
        micros_total, quantity_total = rates.get(key, (0.0, 0.0))
        estimated = quantity > 0 and quantity_total > 0
        counts["estimated_events" if estimated else "unpriced_events"] += 1
        add(bot, resource, quantity * micros_total / quantity_total / 1_000_000 if estimated else 0.0)

    if len(months) > 1:
        raise ValueError(f"the export spans {', '.join(sorted(months))}; the budget is monthly, so pass --month")

    if cf_usage is not None:
        for bot, metrics in cf_usage.get("bots", {}).items():
            for metric, quantity in metrics.items():
                add(bot, f"cloudflare:{estimator.RESOURCE_TYPE.get(metric, 'other')}",
                    estimator.metric_cost(metric, float(quantity), prices))

    if cf_account is not None:
        if month is not None and cf_account.get("month") != month:
            raise ValueError("the Cloudflare usage is for another month")
        for metric, quantity in cf_account["metrics"].items():
            billable = max(0.0, float(quantity) - float(prices[metric]["included_quantity"]))
            add(CF_ACCOUNT, f"cloudflare:{estimator.RESOURCE_TYPE[metric]}",
                estimator.metric_cost(metric, billable, prices))
        add(CF_ACCOUNT, "cloudflare:plan_fee", float(prices["_plan"]["monthly_fee_usd"]))

    total = round(sum(by_resource.values()), 6)
    if budget_usd is None:
        status = "not configured"
    elif total > budget_usd:
        status = "exceeded"
    else:
        if warn_usd is None:
            warn_usd = round(estimator.ALERT_FRACTION * budget_usd, 6)
        status = "alert" if total >= warn_usd else "ok"
    return {
        "month": month or next(iter(months), None),
        "total_usd": total,
        "total_is_lower_bound": counts["unpriced_events"] > 0,
        "by_bot_usd": {k: round(v, 6) for k, v in sorted(by_bot.items())},
        "by_resource_usd": {k: round(v, 6) for k, v in sorted(by_resource.items())},
        "budget_usd": budget_usd,
        "warn_usd": warn_usd if budget_usd is not None else None,
        "budget_status": status,
        "not_counted": NOT_COUNTED + (CF_NOT_COUNTED if cf_account is not None else
                                      ["Cloudflare plan fee and account usage (no account usage file given)"]),
        **counts,
    }


def _read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("usage_events", type=Path)
    parser.add_argument("--month", help="YYYY-MM; required when the export spans more than one month")
    parser.add_argument("--cloudflare-usage", type=Path, help="this month's Cloudflare usage per bot")
    parser.add_argument("--cloudflare-account", type=Path, help="output of cloudflare_usage_collect.py")
    parser.add_argument("--prices", type=Path, help="price table for the Cloudflare usage")
    parser.add_argument("--budget-usd", type=float)
    parser.add_argument("--warn-usd", type=float)
    args = parser.parse_args(argv)
    try:
        if args.budget_usd is None:
            owner = _read(BUDGET_FILE)
            args.budget_usd = float(owner["monthly_budget_usd"])
            if args.warn_usd is None:
                args.warn_usd = float(owner["warn_usd"])
        result = build(load_rows(_read(args.usage_events)), month=args.month,
                       cf_usage=_read(args.cloudflare_usage) if args.cloudflare_usage else None,
                       prices=_read(args.prices) if args.prices else None, budget_usd=args.budget_usd,
                       warn_usd=args.warn_usd,
                       cf_account=_read(args.cloudflare_account) if args.cloudflare_account else None)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ZeroDivisionError) as error:
        print(f"cost receipts stopped: {error}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    if result["budget_status"] in ("alert", "exceeded"):
        print(f"budget {result['budget_status']}: ${result['total_usd']:.2f} of ${result['budget_usd']:.2f}", file=sys.stderr)
    return 1 if result["budget_status"] == "exceeded" else 0


if __name__ == "__main__":
    sys.exit(main())
