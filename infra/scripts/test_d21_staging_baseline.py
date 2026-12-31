"""D21-07: migrations applied on top of the staging schema snapshot give the same schema as a fresh build."""

import re
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = sorted((ROOT / "infra" / "migrations").glob("*.sql"))
SNAPSHOT = ROOT / "infra" / "release" / "staging-baseline-schema.sql"


def shape(db: sqlite3.Connection) -> dict:
    """Tables with their columns, plus view, index and trigger names. SQL text differs after ALTER TABLE."""
    rows = db.execute("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
    return {
        (kind, name): sorted(r[1:4] for r in db.execute(f'PRAGMA table_info("{name}")')) if kind == "table" else None
        for kind, name in rows
    }


class StagingBaselineTests(unittest.TestCase):
    def test_migrations_on_the_staging_snapshot_match_a_fresh_build(self):
        sql = SNAPSHOT.read_text()
        last = re.search(r"^-- last-applied: (\S+)$", sql, re.M).group(1)
        self.assertIn(last, [m.name for m in MIGRATIONS])
        baseline, fresh = sqlite3.connect(":memory:"), sqlite3.connect(":memory:")
        baseline.executescript(sql)
        for migration in MIGRATIONS:
            fresh.executescript(migration.read_text())
            if migration.name > last:
                baseline.executescript(migration.read_text())
        self.assertEqual(shape(baseline), shape(fresh))


if __name__ == "__main__":
    unittest.main()
