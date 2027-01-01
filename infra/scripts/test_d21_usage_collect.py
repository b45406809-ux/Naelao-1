"""D21-09: account-wide Cloudflare usage is turned into the price table's metrics, and a failed query stops the run."""

import json
import unittest
from datetime import date
from pathlib import Path

import cloudflare_usage_collect as collector

TABLE = Path(__file__).resolve().parents[1] / "release" / "cloudflare-prices.json"


def fake(rows_by_dataset):
    def post(body):
        dataset = body["query"].split("rows: ")[1].split("(")[0]
        return {"data": {"viewer": {"accounts": [{"rows": rows_by_dataset.get(dataset, [])}]}}}
    return post


ROWS = {
    "workersInvocationsAdaptive": [{"sum": {"requests": 5, "cpuTimeUs": 3000}}],
    "r2OperationsAdaptiveGroups": [{"dimensions": {"actionType": a}, "sum": {"requests": n}}
                                   for a, n in (("PutObject", 2), ("GetObject", 3), ("DeleteObject", 9), ("NewOne", 1))],
    "r2StorageAdaptiveGroups": [{"max": {"payloadSize": 31_000_000_000, "metadataSize": 0}}],
    "containersUsageAdaptiveGroups": [{"sum": {"cpuTimeSec": 10, "allocatedMemory": 2 * 2**30, "allocatedDisk": 5e9,
                                               "txBytes": None}}],
    "browserRenderingBrowserTimeUsageAdaptiveGroups": [{"sum": {"totalSessionDurationMs": 7_200_000}}],
    "browserRenderingBindingSessionsAdaptiveGroups": [{"max": {"maxConcurrentSessions": 30}}],
}


class CollectTests(unittest.TestCase):
    def test_units_and_classes(self):
        metrics = collector.collect("2026-12", date(2027, 1, 2), fake(ROWS), "acct")["metrics"]
        self.assertEqual(metrics["workers_cpu_ms"], 3)
        self.assertEqual((metrics["r2_class_a"], metrics["r2_class_b"]), (3, 3))
        self.assertEqual(metrics["r2_storage_gb_month"], 1)
        self.assertEqual((metrics["container_memory_gib_s"], metrics["container_disk_gb_s"]), (2, 5))
        self.assertEqual(metrics["browser_hours"], 2)
        self.assertAlmostEqual(metrics["browser_concurrent"], 30 / 31, places=5)

    def test_every_collected_metric_has_a_price(self):
        metrics = collector.collect("2027-01", date(2027, 1, 1), fake({}), "acct")["metrics"]
        prices = json.loads(TABLE.read_text(encoding="utf-8"))
        self.assertEqual(set(metrics) - set(prices), set())

    def test_a_failed_query_stops_the_run(self):
        with self.assertRaisesRegex(RuntimeError, "not authorized"):
            collector.collect("2027-01", date(2027, 1, 1), lambda body: {"errors": [{"message": "not authorized"}]}, "a")

    def test_a_future_month_is_refused(self):
        with self.assertRaises(ValueError):
            collector.collect("2027-02", date(2027, 1, 1), fake({}), "a")


if __name__ == "__main__":
    unittest.main()
