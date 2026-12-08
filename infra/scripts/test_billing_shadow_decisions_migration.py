import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "infra/migrations/0336_billing_shadow_decisions.sql"


class BillingShadowDecisionsMigrationTest(unittest.TestCase):
    def test_unique_reservation_decision_is_immutable(self):
        db = sqlite3.connect(":memory:")
        db.executescript(MIGRATION.read_text(encoding="utf-8"))
        insert = """INSERT INTO billing_shadow_decisions
          (id,org_id,space_id,reservation_id,run_id,decision_set_json,would_refuse)
          VALUES('shadow-1','org-a','space-a','r-1','run-1','[]',0)"""
        db.execute(insert)
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute(insert.replace("shadow-1", "shadow-2"))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "billing_shadow_decision_immutable"):
            db.execute("UPDATE billing_shadow_decisions SET would_refuse=1 WHERE id='shadow-1'")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "billing_shadow_decision_immutable"):
            db.execute("DELETE FROM billing_shadow_decisions WHERE id='shadow-1'")


if __name__ == "__main__":
    unittest.main()
