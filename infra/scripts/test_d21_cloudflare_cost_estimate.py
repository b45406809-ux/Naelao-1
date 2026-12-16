"""D21-09: cost estimate fixtures (spec D21.M5.1 T1: recorded usage -> expected estimate within 1%)."""

import unittest

import cloudflare_cost_estimate as cost

PRICES = {
    "workers_requests": {"unit_quantity": 1_000_000, "unit_price_usd": 0.30},
    "workers_cpu_ms": {"unit_quantity": 1_000_000, "unit_price_usd": 0.02},
    "d1_rows_read": {"unit_quantity": 1_000_000, "unit_price_usd": 0.001},
    "d1_rows_written": {"unit_quantity": 1_000_000, "unit_price_usd": 1.00},
}
USAGE = {"bots": {
    "bot-a": {"workers_requests": 2_000_000, "workers_cpu_ms": 5_000_000, "d1_rows_read": 10_000_000},
    "bot-b": {"workers_requests": 1_000_000, "d1_rows_written": 500_000},
}}
# Expected by hand: bot-a = 0.60 + 0.10 + 0.01 = 0.71; bot-b = 0.30 + 0.50 = 0.80; total 1.51.


class CostEstimateTests(unittest.TestCase):
    def test_estimate_matches_hand_calculation_within_one_percent(self):
        result = cost.estimate(USAGE, PRICES, budget_usd=None)
        self.assertAlmostEqual(result["total_usd"], 1.51, delta=1.51 * 0.01)
        self.assertAlmostEqual(result["by_bot_usd"]["bot-a"], 0.71, delta=0.71 * 0.01)
        self.assertAlmostEqual(result["by_bot_usd"]["bot-b"], 0.80, delta=0.80 * 0.01)

    def test_per_resource_type_totals_add_up_to_the_total(self):
        result = cost.estimate(USAGE, PRICES, budget_usd=None)
        self.assertAlmostEqual(sum(result["by_resource_type_usd"].values()), result["total_usd"], places=6)
        self.assertAlmostEqual(result["by_resource_type_usd"]["d1"], 0.01 + 0.50, places=6)

    def test_alert_fires_at_80_percent_of_budget_inclusive(self):
        at_limit = cost.estimate(USAGE, PRICES, budget_usd=1.51 / 0.8)
        self.assertEqual(at_limit["budget_status"], "alert")
        self.assertIsNotNone(at_limit["alert"])
        below = cost.estimate(USAGE, PRICES, budget_usd=1.51 / 0.8 * 1.01)
        self.assertEqual(below["budget_status"], "ok")
        self.assertIsNone(below["alert"])

    def test_no_budget_means_no_alert_and_says_so(self):
        result = cost.estimate(USAGE, PRICES, budget_usd=None)
        self.assertEqual(result["budget_status"], "not configured")
        self.assertIsNone(result["alert"])

    def test_missing_price_is_an_error_not_a_zero(self):
        with self.assertRaises(KeyError):
            cost.estimate({"bots": {"x": {"kv_reads": 1}}}, PRICES, budget_usd=None)


if __name__ == "__main__":
    unittest.main()
