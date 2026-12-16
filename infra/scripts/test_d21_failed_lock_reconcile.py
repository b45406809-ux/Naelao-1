"""D21-03: generic failed-staging-lock reconcile (spec D21.M4.4). Uses the MemoryD1 double from test_release_migrations."""

import unittest

import release_migrations as release
from test_release_migrations import MemoryD1

MIGRATION = "0312_usage_events_token_split.sql"


def staging_d1(lock):
    d1 = MemoryD1()
    d1.tables.update((release.META_TABLE, release.MIGRATION_TABLE, release.LOCK_TABLE))
    d1.meta.update({"environment": "staging", "database_id": "db-1"})
    d1.lock = lock
    return d1


def failed_lock(**overrides):
    lock = {
        "lock_id": "schema", "owner": "some-workflow-1234", "last_migration": MIGRATION,
        "last_error": "Wrangler exited 1", "acquired_at": "2026-11-30 16:31:31",
    }
    lock.update(overrides)
    return lock


class FailedStagingLockReconcileTests(unittest.TestCase):
    def reconcile(self, d1, environment="staging"):
        return release.reconcile_failed_staging_lock(d1, environment=environment, database_id="db-1")

    def test_clears_a_failed_lock_whose_migration_has_no_receipt_without_naming_the_run(self):
        d1 = staging_d1(failed_lock())
        state = self.reconcile(d1)
        self.assertTrue(state["reconciled"])
        self.assertIsNone(state["lock"])
        self.assertEqual(state["previousOwner"], "some-workflow-1234")
        self.assertEqual(len(d1.applied_sql), 1)

    def test_keeps_a_lock_with_no_recorded_failure(self):
        d1 = staging_d1(failed_lock(last_error=None))
        with self.assertRaisesRegex(release.ReleaseError, "no recorded failure"):
            self.reconcile(d1)
        self.assertIsNotNone(d1.lock)
        self.assertFalse(d1.applied_sql)

    def test_keeps_a_lock_whose_migration_has_a_durable_receipt(self):
        d1 = staging_d1(failed_lock())
        d1.ledger[MIGRATION] = {"filename": MIGRATION, "sha256": "a" * 64, "status": "applied", "execution_id": "prior"}
        with self.assertRaisesRegex(release.ReleaseError, "durable ledger receipt"):
            self.reconcile(d1)
        self.assertIsNotNone(d1.lock)
        self.assertFalse(d1.applied_sql)

    def test_refuses_production(self):
        d1 = staging_d1(failed_lock())
        with self.assertRaisesRegex(release.ReleaseError, "restricted to staging"):
            self.reconcile(d1, environment="production")
        self.assertIsNotNone(d1.lock)
        self.assertFalse(d1.applied_sql)

    def test_no_lock_is_a_no_op(self):
        d1 = staging_d1(None)
        state = self.reconcile(d1)
        self.assertFalse(state["reconciled"])
        self.assertFalse(d1.applied_sql)


if __name__ == "__main__":
    unittest.main()
