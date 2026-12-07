import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class QaLabMigrationTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
