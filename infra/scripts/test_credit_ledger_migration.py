import sqlite3
import unittest
from time import perf_counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "infra/migrations/0335_credit_ledger.sql"


class CreditLedgerMigrationTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(MIGRATION.read_text(encoding="utf-8"))

    def insert(self, entry_id, kind, payer, entry_type, delta, key, overdraft=0):
        self.db.execute(
            """INSERT INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,overdraft_allowed)
               VALUES(?,?,?,?,?,?,?)""",
            (entry_id, kind, payer, entry_type, delta, key, overdraft),
        )

    def test_atomic_balance_guard_append_only_and_idempotency(self):
        self.insert("grant", "space_wallet", "owner-a", "grant", 5, "grant:1")
        self.insert("debit", "space_wallet", "owner-a", "debit", -5, "usage:1")
        self.assertEqual(self.db.execute("SELECT balance_credits FROM credit_ledger_snapshots").fetchone(), (0,))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "credit_balance_insufficient"):
            self.insert("overspend", "space_wallet", "owner-a", "debit", -1, "usage:2")
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert("replay", "space_wallet", "owner-a", "grant", 1, "grant:1")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "credit_ledger_append_only"):
            self.db.execute("UPDATE credit_ledger SET delta_credits=99 WHERE id='grant'")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "credit_ledger_append_only"):
            self.db.execute("DELETE FROM credit_ledger WHERE id='grant'")

    def test_overdraft_requires_explicit_flag_and_snapshot_tracks_result(self):
        self.insert("overdraft", "consumer_credits", "customer-a", "debit", -3, "charge:1", 1)
        self.assertEqual(self.db.execute("SELECT balance_credits FROM credit_ledger_snapshots").fetchone(), (-3,))
        self.insert("topup", "consumer_credits", "customer-a", "grant", 5, "grant:2")
        self.assertEqual(self.db.execute("SELECT balance_credits FROM credit_ledger_snapshots").fetchone(), (2,))

    def test_million_row_snapshot_balance_lookup(self):
        self.db.executemany(
            """INSERT INTO credit_ledger(id,payer_kind,payer_id,entry_type,delta_credits,idempotency_key,created_at)
               VALUES(?,'space_wallet','owner-load','grant',1,?,datetime('now',?))""",
            ((f"entry-{i}", f"grant-{i}", f"-{i % 365} days") for i in range(1_000_000)),
        )
        started = perf_counter()
        balance = self.db.execute(
            "SELECT balance_credits FROM credit_ledger_snapshots WHERE payer_kind=? AND payer_id=?",
            ("space_wallet", "owner-load"),
        ).fetchone()[0]
        elapsed_ms = (perf_counter() - started) * 1_000
        self.assertEqual(balance, 1_000_000)
        self.assertLess(elapsed_ms, 50)


if __name__ == "__main__":
    unittest.main()
