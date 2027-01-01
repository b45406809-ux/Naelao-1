"""D21-09 / D10.M11.10: one month of account-wide Cloudflare usage from the GraphQL Analytics API (read only).

Needs CLOUDFLARE_API_TOKEN with "Account Analytics: Read" and CLOUDFLARE_ACCOUNT_ID. Prints
{"month": "YYYY-MM", "metrics": {<metric in infra/release/cloudflare-prices.json>: quantity}}.
Any query that fails stops the run: a missing source must never read as zero cost.
Storage is accrued GB-months (sum of each day's peak / days in the month).
"""

from __future__ import annotations

import argparse
import calendar
import json
import os
import sys
import urllib.request
from datetime import date, datetime, timezone
from typing import Any, Callable

URL = "https://api.cloudflare.com/client/v4/graphql"
LIMIT = 10000
GB = 1e9
GIB = 2**30

R2_FREE = {"DeleteObject", "DeleteBucket", "AbortMultipartUpload"}
R2_CLASS_B = {"HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption", "GetBucketLocation",
              "GetBucketCors", "GetBucketLifecycleConfiguration"}
KV_ACTIONS = {"read": "kv_reads", "write": "kv_writes", "delete": "kv_deletes", "list": "kv_lists"}

# name -> (dataset, selection)
QUERIES = {
    "workers": ("workersInvocationsAdaptive", "sum { requests cpuTimeUs }"),
    "do_requests": ("durableObjectsInvocationsAdaptiveGroups", "sum { requests }"),
    "do_periodic": ("durableObjectsPeriodicGroups", "sum { duration rowsRead rowsWritten }"),
    "do_storage": ("durableObjectsSqlStorageGroups", "dimensions { date namespaceId } max { storedBytes }"),
    "d1": ("d1AnalyticsAdaptiveGroups", "sum { rowsRead rowsWritten }"),
    "d1_storage": ("d1StorageAdaptiveGroups", "dimensions { date databaseId } max { databaseSizeBytes }"),
    "r2_ops": ("r2OperationsAdaptiveGroups", "dimensions { actionType } sum { requests }"),
    "r2_storage": ("r2StorageAdaptiveGroups", "dimensions { date bucketName storageClass } max { payloadSize metadataSize }"),
    "kv_ops": ("kvOperationsAdaptiveGroups", "dimensions { actionType } sum { requests }"),
    "kv_storage": ("kvStorageAdaptiveGroups", "dimensions { date namespaceId } max { byteCount }"),
    "queues": ("queueMessageOperationsAdaptiveGroups", "sum { billableOperations }"),
    "containers": ("containersUsageAdaptiveGroups", "sum { cpuTimeSec allocatedMemory allocatedDisk txBytes }"),
    "browser_time": ("browserRenderingBrowserTimeUsageAdaptiveGroups", "sum { totalSessionDurationMs }"),
    "browser_peaks": ("browserRenderingBindingSessionsAdaptiveGroups", "dimensions { date } max { maxConcurrentSessions }"),
    "vector_queries": ("vectorizeV2QueriesAdaptiveGroups", "sum { queriedVectorDimensions }"),
    "vector_storage": ("vectorizeV2StorageAdaptiveGroups", "dimensions { date indexName } max { storedVectorDimensions }"),
}


def month_range(month: str, today: date) -> tuple[date, date, int]:
    first = datetime.strptime(month, "%Y-%m").date()
    days = calendar.monthrange(first.year, first.month)[1]
    if first > today:
        raise ValueError(f"{month} has not started")
    return first, min(today, first.replace(day=days)), days


def _total(rows: list[dict], field: str, block: str = "sum") -> float:
    return float(sum((row[block][field] or 0) for row in rows))


def _daily(rows: list[dict], *fields: str) -> float:
    """Sum of every resource's daily peak."""
    return float(sum((row["max"][field] or 0) for row in rows for field in fields))


def summarise(data: dict[str, list[dict]], *, elapsed_days: int, month_days: int) -> dict[str, float]:
    metrics: dict[str, float] = {
        "workers_requests": _total(data["workers"], "requests"),
        "workers_cpu_ms": _total(data["workers"], "cpuTimeUs") / 1000,
        "do_requests": _total(data["do_requests"], "requests"),
        "do_duration_gb_s": _total(data["do_periodic"], "duration"),
        "do_rows_read": _total(data["do_periodic"], "rowsRead"),
        "do_rows_written": _total(data["do_periodic"], "rowsWritten"),
        "do_sql_storage_gb_month": _daily(data["do_storage"], "storedBytes") / GB / month_days,
        "d1_rows_read": _total(data["d1"], "rowsRead"),
        "d1_rows_written": _total(data["d1"], "rowsWritten"),
        "d1_storage_gb_month": _daily(data["d1_storage"], "databaseSizeBytes") / GB / month_days,
        "r2_class_a": 0.0,
        "r2_class_b": 0.0,
        "r2_storage_gb_month": _daily(data["r2_storage"], "payloadSize", "metadataSize") / GB / month_days,
        **{metric: 0.0 for metric in KV_ACTIONS.values()},
        "kv_storage_gb_month": _daily(data["kv_storage"], "byteCount") / GB / month_days,
        "queue_operations": _total(data["queues"], "billableOperations"),
        "container_cpu_vcpu_s": _total(data["containers"], "cpuTimeSec"),
        "container_memory_gib_s": _total(data["containers"], "allocatedMemory") / GIB,
        "container_disk_gb_s": _total(data["containers"], "allocatedDisk") / GB,
        "container_egress_gb": _total(data["containers"], "txBytes") / GB,
        "browser_hours": _total(data["browser_time"], "totalSessionDurationMs") / 3_600_000,
        # Billed as the monthly average of each day's peak; a day with no row had none.
        "browser_concurrent": _daily(data["browser_peaks"], "maxConcurrentSessions") / elapsed_days,
        "vectorize_queried_dimensions": _total(data["vector_queries"], "queriedVectorDimensions"),
        "vectorize_stored_dimensions": _daily(data["vector_storage"], "storedVectorDimensions") / month_days,
    }
    for row in data["r2_ops"]:
        action = row["dimensions"]["actionType"]
        if action not in R2_FREE:  # an unknown action counts at the dearer class
            metrics["r2_class_b" if action in R2_CLASS_B else "r2_class_a"] += row["sum"]["requests"] or 0
    for row in data["kv_ops"]:
        metrics[KV_ACTIONS.get(row["dimensions"]["actionType"], "kv_writes")] += row["sum"]["requests"] or 0
    return {name: round(value, 6) for name, value in metrics.items()}


def collect(month: str, today: date, post: Callable[[dict], Any], account: str) -> dict[str, Any]:
    first, last, month_days = month_range(month, today)
    data: dict[str, list[dict]] = {}
    for name, (dataset, selection) in QUERIES.items():
        query = ("query($account: string!, $first: Date!, $last: Date!) { viewer { accounts(filter: {accountTag: $account}) "
                 f"{{ rows: {dataset}(limit: {LIMIT}, filter: {{date_geq: $first, date_leq: $last}}) {{ {selection} }} }} }} }}")
        answer = post({"query": query, "variables": {"account": account, "first": str(first), "last": str(last)}})
        if answer.get("errors"):
            raise RuntimeError(f"{dataset}: {answer['errors'][0].get('message')}")
        rows = answer["data"]["viewer"]["accounts"][0]["rows"]
        if len(rows) >= LIMIT:
            raise RuntimeError(f"{dataset}: more than {LIMIT} rows, the total would be cut short")
        data[name] = rows
    return {"month": month, "metrics": summarise(data, elapsed_days=(last - first).days + 1, month_days=month_days)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    today = datetime.now(timezone.utc).date()
    parser.add_argument("--month", default=today.strftime("%Y-%m"))
    args = parser.parse_args(argv)
    try:
        token, account = os.environ["CLOUDFLARE_API_TOKEN"], os.environ["CLOUDFLARE_ACCOUNT_ID"]

        def post(body: dict) -> Any:
            request = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST", headers={
                "Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "cost-report"})
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)

        print(json.dumps(collect(args.month, today, post, account), indent=2))
    except (KeyError, ValueError, RuntimeError, OSError, IndexError, TypeError) as error:
        print(f"usage collection stopped: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
