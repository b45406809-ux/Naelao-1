"""D21-09: per-bot and per-resource cost receipts from a usage_events export, with an owner-budget exit code."""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import cloudflare_cost_receipts as receipts


def row(row_id, **fields):
    base = {"id": row_id, "event_type": "llm_tokens", "quantity": 100, "recorded_at": "2026-12-05T10:00:00Z",
            "project_id": "bot-a", "provider": "openrouter", "model_id": "m1",
            "provider_cost_micros": None, "charge_micros": None}
    base.update(fields)
    return base


ROWS = [
    row("1", provider_cost_micros=400_000, charge_micros=500_000),
    row("2", project_id="bot-b", event_type="infra_credits", provider=None, model_id=None, charge_micros=200_000),
    row("3", project_id=None, provider_cost_micros=100_000),
]
# Owner cost by hand: bot-a 0.40 (provider cost wins over charge), bot-b 0.20 (charge only), unattributed 0.10.
PRICES = {"workers_requests": {"unit_quantity": 1_000_000, "unit_price_usd": 0.30}}
CF_USAGE = {"bots": {"bot-a": {"workers_requests": 1_000_000}}}


class ReceiptTests(unittest.TestCase):
    def test_per_bot_and_per_resource_totals(self):
        result = receipts.build(ROWS)
        self.assertEqual(result["total_usd"], 0.7)
        self.assertEqual(result["by_bot_usd"], {"(unattributed)": 0.1, "bot-a": 0.4, "bot-b": 0.2})
        self.assertEqual(result["by_resource_usd"], {"infra_credits": 0.2, "llm_tokens:openrouter/m1": 0.5})
        self.assertEqual(result["charge_fallback_events"], 1)

    def test_cloudflare_usage_is_added_with_owner_prices(self):
        result = receipts.build(ROWS, cf_usage=CF_USAGE, prices=PRICES)
        self.assertEqual(result["total_usd"], 1.0)
        self.assertEqual(result["by_bot_usd"]["bot-a"], 0.7)
        self.assertEqual(result["by_resource_usd"]["cloudflare:workers"], 0.3)

    def test_cloudflare_usage_without_prices_is_an_error(self):
        with self.assertRaises(ValueError):
            receipts.build(ROWS, cf_usage=CF_USAGE)

    def test_unpriced_byok_seed_and_duplicate_rows(self):
        result = receipts.build([
            row("1", cost_credits=5, model_id="no-priced-peer"),
            row("2", event_type="llm_tokens_byok", provider_cost_micros=900_000, charge_micros=0),
            row("3", provider_cost_micros=900_000, seed_batch_id="seed-1"),
            row("4", provider_cost_micros=100_000),
            row("4", provider_cost_micros=100_000),
        ])
        self.assertEqual(result["total_usd"], 0.1)
        self.assertEqual(result["unpriced_events"], 1)
        self.assertTrue(result["total_is_lower_bound"])
        self.assertEqual(result["byok_events"], 1)
        self.assertEqual(result["seed_events_skipped"], 1)
        self.assertEqual(result["duplicate_events_skipped"], 1)

    def test_more_than_one_month_needs_a_month_filter(self):
        rows = [row("1", provider_cost_micros=1), row("2", provider_cost_micros=1_000_000, recorded_at="2026-11-30 23:00:00")]
        with self.assertRaises(ValueError):
            receipts.build(rows)
        self.assertEqual(receipts.build(rows, month="2026-11")["total_usd"], 1.0)

    def test_unpriced_events_take_the_months_rate_for_the_same_model(self):
        result = receipts.build([row("1", provider_cost_micros=300_000), row("2", quantity=200),
                                 row("3", model_id="other", quantity=200)])
        self.assertEqual(result["total_usd"], 0.9)
        self.assertEqual((result["estimated_events"], result["unpriced_events"]), (1, 1))

    def test_account_usage_takes_off_allowances_adds_the_fee_and_drops_internal_charges(self):
        prices = {"_plan": {"monthly_fee_usd": 5},
                  "browser_hours": {"unit_quantity": 1, "unit_price_usd": 0.09, "included_quantity": 10}}
        account = {"month": "2026-12", "metrics": {"browser_hours": 110}}
        result = receipts.build(ROWS, month="2026-12", cf_account=account, prices=prices)
        self.assertEqual(result["by_resource_usd"]["cloudflare:browser"], 9.0)
        self.assertEqual(result["by_resource_usd"]["cloudflare:plan_fee"], 5.0)
        self.assertEqual(result["internal_charge_events_skipped"], 1)
        self.assertEqual(result["total_usd"], 14.5)
        with self.assertRaises(ValueError):
            receipts.build(ROWS, month="2026-11", cf_account=account, prices=prices)

    def test_budget_states(self):
        self.assertEqual(receipts.build(ROWS)["budget_status"], "not configured")
        self.assertEqual(receipts.build(ROWS, budget_usd=1.0)["budget_status"], "ok")
        self.assertEqual(receipts.build(ROWS, budget_usd=0.875)["budget_status"], "alert")
        self.assertEqual(receipts.build(ROWS, budget_usd=0.7)["budget_status"], "alert")
        self.assertEqual(receipts.build(ROWS, budget_usd=0.69)["budget_status"], "exceeded")

    def test_owner_budget_warns_at_35_of_45(self):
        def status(micros):
            return self.cli_status([row("1", provider_cost_micros=micros)])

        self.assertEqual(status(34_999_999), (0, "ok"))
        self.assertEqual(status(35_000_000), (0, "alert"))
        self.assertEqual(status(45_000_000), (0, "alert"))
        self.assertEqual(status(45_000_001), (1, "exceeded"))

    def cli_status(self, export):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "usage.json"
            path.write_text(json.dumps(export), encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                code = receipts.main([str(path)])
            return code, json.loads(out.getvalue())["budget_status"]

    def test_bad_values_are_errors(self):
        with self.assertRaises(ValueError):
            receipts.build([row("1", provider_cost_micros=-1)])
        with self.assertRaises(ValueError):
            receipts.build(ROWS, budget_usd=float("nan"))


class CliTests(unittest.TestCase):
    def run_cli(self, export, *args):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "usage.json"
            path.write_text(json.dumps(export), encoding="utf-8")
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = receipts.main([str(path), *args])
            return code, out.getvalue(), err.getvalue()

    def test_exit_codes(self):
        self.assertEqual(self.run_cli(ROWS)[0], 0)  # far under the owner budget
        code, out, err = self.run_cli(ROWS, "--budget-usd", "0.5")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out)["budget_status"], "exceeded")
        self.assertIn("budget", err)
        self.assertEqual(self.run_cli({"nope": 1})[0], 2)

    def test_reads_wrangler_d1_json_output_and_rejects_a_failed_query(self):
        code, out, _ = self.run_cli([{"results": ROWS, "success": True, "meta": {}}])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["total_usd"], 0.7)
        self.assertEqual(self.run_cli([{"results": [], "success": False}])[0], 2)


if __name__ == "__main__":
    unittest.main()
