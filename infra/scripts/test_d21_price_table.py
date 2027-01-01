"""D21-09: the dated Cloudflare price table prices every metric the estimator knows."""

import json
import unittest
from pathlib import Path

import cloudflare_cost_estimate as estimator

TABLE = Path(__file__).resolve().parents[1] / "release" / "cloudflare-prices.json"


class PriceTableTests(unittest.TestCase):
    def test_every_metric_has_a_positive_price_with_its_source_and_date(self):
        prices = json.loads(TABLE.read_text(encoding="utf-8"))
        self.assertRegex(prices["_source"]["read_on"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertTrue(prices["_source"]["urls"])
        self.assertEqual(set(prices) - {"_source", "_plan"}, set(estimator.RESOURCE_TYPE))
        for metric in estimator.RESOURCE_TYPE:
            self.assertGreater(estimator.metric_cost(metric, prices[metric]["unit_quantity"], prices), 0)


if __name__ == "__main__":
    unittest.main()
