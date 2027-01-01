"""D21-09: monthly Cloudflare cost estimate per resource type and per bot, with an owner-budget alert (spec D21.M5.1).

Inputs are supplied by the caller and never assumed here:
- usage: {"bots": {<bot id>: {<metric>: <quantity>}}} for one month, from recorded usage exports.
- prices: {<metric>: {"unit_quantity": <units per price>, "unit_price_usd": <USD per unit_quantity>}}.
  Ruling R-D21-9: no price table is bundled. Cloudflare list prices are not verified in this repo, so the
  estimate is only as good as the table the owner supplies. Cost if wrong: estimates are off by the price error.
- budget_usd: the owner's monthly budget. Absent budget means no alert and the output says so.
The alert fires at ALERT_FRACTION (80%) of the budget, inclusive.
"""

import json
import sys
from pathlib import Path
from typing import Any

ALERT_FRACTION = 0.8
# Metric -> resource type, so per-type totals can be reported next to per-bot totals.
RESOURCE_TYPE = {
    "workers_requests": "workers", "workers_cpu_ms": "workers",
    "do_requests": "durable_objects", "do_duration_gb_s": "durable_objects",
    "d1_rows_read": "d1", "d1_rows_written": "d1",
    "r2_class_a": "r2", "r2_class_b": "r2", "r2_storage_gb_month": "r2",
    "kv_reads": "kv", "kv_writes": "kv",
    "queue_operations": "queues", "analytics_datapoints": "analytics_engine",
    "do_rows_read": "durable_objects", "do_rows_written": "durable_objects",
    "do_sql_storage_gb_month": "durable_objects", "d1_storage_gb_month": "d1",
    "kv_deletes": "kv", "kv_lists": "kv", "kv_storage_gb_month": "kv",
    "container_cpu_vcpu_s": "containers", "container_memory_gib_s": "containers", "container_disk_gb_s": "containers",
    "container_egress_gb": "containers", "browser_hours": "browser", "browser_concurrent": "browser",
    "vectorize_queried_dimensions": "vectorize", "vectorize_stored_dimensions": "vectorize",
}


def metric_cost(metric: str, quantity: float, prices: dict[str, Any]) -> float:
    if metric not in prices:
        raise KeyError(f"no price for metric {metric}")
    price = prices[metric]
    return quantity / float(price["unit_quantity"]) * float(price["unit_price_usd"])


def estimate(usage: dict[str, Any], prices: dict[str, Any], budget_usd: float | None) -> dict[str, Any]:
    by_type: dict[str, float] = {}
    by_bot: dict[str, float] = {}
    for bot, metrics in sorted(usage.get("bots", {}).items()):
        for metric, quantity in sorted(metrics.items()):
            cost = metric_cost(metric, float(quantity), prices)
            kind = RESOURCE_TYPE.get(metric, "other")
            by_type[kind] = by_type.get(kind, 0.0) + cost
            by_bot[bot] = by_bot.get(bot, 0.0) + cost
    total = sum(by_type.values())
    alert = None
    if budget_usd is not None:
        if total >= ALERT_FRACTION * budget_usd:
            alert = f"estimated ${total:.2f} is at or above {int(ALERT_FRACTION * 100)}% of the ${budget_usd:.2f} budget"
    return {
        "total_usd": round(total, 6),
        "by_resource_type_usd": {k: round(v, 6) for k, v in sorted(by_type.items())},
        "by_bot_usd": {k: round(v, 6) for k, v in sorted(by_bot.items())},
        "budget_usd": budget_usd,
        "alert": alert,
        "budget_status": "not configured" if budget_usd is None else ("alert" if alert else "ok"),
    }


def main(argv: list[str]) -> int:
    if len(argv) not in (3, 4):
        print("usage: cloudflare_cost_estimate.py <usage.json> <prices.json> [budget_usd]", file=sys.stderr)
        return 2
    usage = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
    prices = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
    budget = float(argv[3]) if len(argv) == 4 else None
    print(json.dumps(estimate(usage, prices, budget), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
