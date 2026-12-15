import tempfile
import unittest
from pathlib import Path

import apply_stack_ids as ids

D1 = "11111111-2222-4333-8444-555555555555"
KV = "a" * 32


class ApplyStackIdsTests(unittest.TestCase):
    def workers(self, root: Path) -> Path:
        worker = root / "demo"
        worker.mkdir(parents=True)
        (worker / "wrangler.toml").write_text(
            '[[env.production.d1_databases]]\nbinding = "PLATFORM_DB"\ndatabase_id = "REPLACE_WITH_PROD_D1_ID"\n'
            '[[env.production.kv_namespaces]]\nbinding = "CONFIG"\nid = "REPLACE_WITH_PROD_KV_CONFIG_ID"\n'
            '[[env.staging.kv_namespaces]]\nbinding = "CONFIG"\nid = "REPLACE_WITH_STAGING_KV_CONFIG_ID"\n',
            encoding="utf-8",
        )
        return root

    def test_replaces_only_the_requested_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.workers(Path(tmp))
            self.assertEqual(ids.apply("production", {"d1": D1, "kv": {"CONFIG": KV}}, root), [])
            text = (root / "demo" / "wrangler.toml").read_text()
            self.assertIn(D1, text)
            self.assertIn("REPLACE_WITH_STAGING_KV_CONFIG_ID", text)
            self.assertEqual(ids.find_placeholders("production", root), {})

    def test_rejects_bad_missing_unknown_and_duplicate_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self.workers(Path(tmp))
            self.assertTrue(ids.apply("production", {"d1": "nope", "kv": {}}, root))
            self.assertTrue(ids.apply("production", {"d1": D1, "kv": {"CONFIG": KV, "OTHER": KV}}, root))
            self.assertTrue(ids.apply("production", {"d1": KV, "kv": {"CONFIG": KV}}, root))
            self.assertIn("REPLACE_WITH_PROD_D1_ID", (root / "demo" / "wrangler.toml").read_text())


if __name__ == "__main__":
    unittest.main()
