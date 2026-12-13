import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
STUBS = """
CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT);
CREATE TABLE products(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE product_end_users(product_space_id TEXT, end_user_id TEXT, email_verified_at TEXT,
  suspended_at TEXT, deleted_at TEXT, PRIMARY KEY(product_space_id, end_user_id));
CREATE TABLE password_reset_tokens(id TEXT, product_space_id TEXT, end_user_id TEXT, used_at TEXT);
CREATE TABLE email_verification_tokens(id TEXT, product_space_id TEXT, end_user_id TEXT, used_at TEXT);
"""
LOGOUT = "UPDATE product_end_users SET security_generation = security_generation + 1 WHERE product_space_id=? AND end_user_id=?"


def database(with_fix):
    db = sqlite3.connect(":memory:")
    db.executescript(STUBS)
    db.executescript((ROOT / "infra/migrations/0227_product_account_recovery_generation_and_email_outbox.sql").read_text())
    if with_fix:
        db.executescript((ROOT / "infra/migrations/0346_product_account_security_journal_products_tenant.sql").read_text())
    return db


class ProductAccountSecurityJournalMigrationTest(unittest.TestCase):
    def test_product_without_spaces_row_journals_tenant_from_registry(self):
        before = database(with_fix=False)
        before.execute("INSERT INTO products(id,tenant_id) VALUES('prod','tenant')")
        before.execute("INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('prod','u1')")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "product_account_security_outbox_missing"):
            before.execute(LOGOUT, ("prod", "u1"))

        after = database(with_fix=True)
        after.execute("INSERT INTO products(id,tenant_id) VALUES('prod','tenant')")
        after.execute("INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('prod','u1')")
        after.execute(LOGOUT, ("prod", "u1"))
        self.assertEqual(
            after.execute("SELECT tenant_id, product_space_id, end_user_id, security_generation FROM product_account_security_outbox").fetchall(),
            [("tenant", "prod", "u1", 1)],
        )

    def test_legacy_spaces_row_still_journals(self):
        db = database(with_fix=True)
        db.execute("INSERT INTO spaces(id,tenant_id) VALUES('legacy','old-tenant')")
        db.execute("INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('legacy','u1')")
        db.execute(LOGOUT, ("legacy", "u1"))
        self.assertEqual(db.execute("SELECT tenant_id FROM product_account_security_outbox").fetchall(), [("old-tenant",)])

    def test_unknown_product_still_aborts(self):
        db = database(with_fix=True)
        db.execute("INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('ghost','u1')")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "product_account_security_outbox_missing"):
            db.execute(LOGOUT, ("ghost", "u1"))


if __name__ == "__main__":
    unittest.main()
