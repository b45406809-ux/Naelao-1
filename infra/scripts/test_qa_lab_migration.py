import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class QaLabMigrationTest(unittest.TestCase):
    def test_llm_reservation_max_charge_is_nullable_and_checked(self):
        db = sqlite3.connect(":memory:")
        db.executescript((ROOT / "infra/migrations/0098_llm_token_reservations.sql").read_text())
        db.executescript((ROOT / "infra/migrations/0328_llm_token_reservations_max_charge_micros.sql").read_text())
        db.execute("INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,expires_at) VALUES('legacy','o','s','legacy-run',1,'2099-01-01')")
        db.execute("INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,max_charge_micros,expires_at) VALUES('priced','o','s','priced-run',1,15000,'2099-01-01')")
        self.assertEqual(db.execute("SELECT max_charge_micros FROM llm_token_reservations WHERE id='legacy'").fetchone(), (None,))
        self.assertEqual(db.execute("SELECT max_charge_micros FROM llm_token_reservations WHERE id='priced'").fetchone(), (15000,))
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE llm_token_reservations SET max_charge_micros=-1 WHERE id='priced'")

    def test_qa_lab_defaults_off_and_rejects_invalid_values(self):
        db = sqlite3.connect(":memory:")
        db.executescript((ROOT / "infra/migrations/0002_orgs.sql").read_text())
        db.execute("INSERT INTO orgs(id,name,owner_id) VALUES('ordinary','Ordinary','owner')")
        db.executescript((ROOT / "infra/migrations/0321_org_qa_lab.sql").read_text())

        self.assertEqual(db.execute("SELECT qa_lab FROM orgs WHERE id='ordinary'").fetchone()[0], 0)
        db.execute("INSERT INTO orgs(id,name,owner_id,qa_lab) VALUES('lab','Seed lab','owner',1)")
        self.assertEqual(db.execute("SELECT qa_lab FROM orgs WHERE id='lab'").fetchone()[0], 1)
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE orgs SET qa_lab=2 WHERE id='lab'")

    def test_usage_seed_batch_is_nullable_and_additive(self):
        db = sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE invoices(stripe_invoice_id TEXT); CREATE TABLE subscriptions(org_id TEXT PRIMARY KEY);")
        migrations = [
            "0007_billing_meters.sql",
            "0032_usage_events_idempotency.sql",
            "0109_usage_events_v2.sql",
            "0309_usage_events_metadata.sql",
            "0312_usage_events_token_split.sql",
            "0322_usage_events_qa_seed_batch.sql",
            "0325_usage_events_micro_usd.sql",
            "0327_usage_events_price_status.sql",
        ]
        for migration in migrations:
            db.executescript((ROOT / "infra/migrations" / migration).read_text())
        db.execute("INSERT INTO usage_events(id,org_id,event_type,recorded_at,cost_credits) VALUES('ordinary','tenant','api_call','2026-12-07',3)")
        self.assertEqual(db.execute("SELECT seed_batch_id,cost_credits,charge_micros,provider_cost_micros FROM usage_events WHERE id='ordinary'").fetchone(), (None, 3, None, None))
        self.assertIsNone(db.execute("SELECT price_status FROM usage_events WHERE id='ordinary'").fetchone()[0])
        db.execute("UPDATE usage_events SET seed_batch_id='batch-1' WHERE id='ordinary'")
        self.assertEqual(db.execute("SELECT seed_batch_id FROM usage_events WHERE id='ordinary'").fetchone()[0], "batch-1")
        db.execute("UPDATE usage_events SET charge_micros=34567,provider_cost_micros=30058 WHERE id='ordinary'")
        self.assertEqual(db.execute("SELECT charge_micros,provider_cost_micros FROM usage_events WHERE id='ordinary'").fetchone(), (34567, 30058))
        db.execute("UPDATE usage_events SET charge_micros=0,price_status='unpriced' WHERE id='ordinary'")
        self.assertEqual(db.execute("SELECT charge_micros,price_status FROM usage_events WHERE id='ordinary'").fetchone(), (0, 'unpriced'))
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE usage_events SET price_status='invalid' WHERE id='ordinary'")
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE usage_events SET charge_micros=-1 WHERE id='ordinary'")
        self.assertIsNotNone(db.execute("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_usage_events_seed_batch'").fetchone())

    def test_scheduled_job_seed_batch_is_nullable_and_indexed_by_tenant_space(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""CREATE TABLE scheduled_jobs(
            id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, project_id TEXT NOT NULL
        );""")
        db.executescript((ROOT / "infra/migrations/0323_scheduled_jobs_qa_seed_batch.sql").read_text())
        db.execute("INSERT INTO scheduled_jobs(id,tenant_id,space_id,project_id) VALUES('ordinary','tenant','space','project')")
        self.assertIsNone(db.execute("SELECT seed_batch_id FROM scheduled_jobs WHERE id='ordinary'").fetchone()[0])
        db.execute("UPDATE scheduled_jobs SET seed_batch_id='batch-1' WHERE id='ordinary'")
        self.assertEqual(db.execute("SELECT seed_batch_id FROM scheduled_jobs WHERE id='ordinary'").fetchone()[0], 'batch-1')
        self.assertIsNotNone(db.execute("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_scheduled_jobs_seed_batch'").fetchone())

    def test_scheduled_job_run_seed_batch_is_nullable_and_indexed(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""CREATE TABLE scheduled_job_runs(
            id TEXT PRIMARY KEY, job_id TEXT NOT NULL, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
            project_id TEXT NOT NULL, fired_at INTEGER NOT NULL, ok INTEGER NOT NULL, error TEXT,
            duration_ms INTEGER, skipped_busy INTEGER NOT NULL DEFAULT 0
        );""")
        db.executescript((ROOT / "infra/migrations/0324_scheduled_job_runs_qa_seed_batch.sql").read_text())
        db.execute("INSERT INTO scheduled_job_runs(id,job_id,space_id,tenant_id,project_id,fired_at,ok) VALUES('ordinary','job','space','tenant','project',1,1)")
        self.assertIsNone(db.execute("SELECT seed_batch_id FROM scheduled_job_runs WHERE id='ordinary'").fetchone()[0])
        db.execute("UPDATE scheduled_job_runs SET seed_batch_id='batch-1' WHERE id='ordinary'")
        self.assertEqual(db.execute("SELECT seed_batch_id FROM scheduled_job_runs WHERE id='ordinary'").fetchone()[0], "batch-1")
        self.assertIsNotNone(db.execute("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_scheduled_job_runs_qa_seed_batch'").fetchone())

    def test_decision_reservation_micro_usd_is_additive_and_checked(self):
        db = sqlite3.connect(":memory:")
        db.executescript("CREATE TABLE orgs(id TEXT PRIMARY KEY); CREATE TABLE spaces(id TEXT PRIMARY KEY);")
        db.executescript((ROOT / "infra/migrations/0152_decision_call_reservations.sql").read_text())
        db.executescript((ROOT / "infra/migrations/0153_decision_provider_usage_receipts.sql").read_text())
        db.execute("INSERT INTO orgs(id) VALUES('o')")
        db.execute("INSERT INTO spaces(id) VALUES('s')")
        db.executescript((ROOT / "infra/migrations/0326_decision_call_reservations_micro_usd.sql").read_text())
        db.execute("INSERT INTO decision_call_reservations(id,org_id,space_id,run_id,model_id,price_snapshot,input_usd_per_token,output_usd_per_token,max_tokens,max_credits,status,cost_credits,provider_cost_usd) VALUES('r','o','s','run','m','{}',0,0,100,100,'settled',5,0.005)")
        self.assertEqual(db.execute("SELECT cost_credits,provider_cost_usd,charge_micros,provider_cost_micros FROM decision_call_reservations WHERE id='r'").fetchone(), (5, 0.005, None, None))
        db.execute("UPDATE decision_call_reservations SET charge_micros=5750,provider_cost_micros=5000 WHERE id='r'")
        self.assertEqual(db.execute("SELECT charge_micros,provider_cost_micros FROM decision_call_reservations WHERE id='r'").fetchone(), (5750, 5000))
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE decision_call_reservations SET provider_cost_micros=-1 WHERE id='r'")


if __name__ == "__main__":
    unittest.main()
