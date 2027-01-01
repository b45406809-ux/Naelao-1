"""D21-07: apply every migration to an empty SQLite database and compare the schema hash (spec D21.M4.3).

The hash is release_migrations.schema_fingerprint, the same function the release tool uses on live D1.
The committed value is d21_schema_fingerprint.json beside this file. After adding or changing a migration run

    python3 infra/scripts/test_d21_schema_fingerprint.py --update

and commit the JSON with the migration.

Not covered: applying the migrations on top of the staging baseline snapshot (no snapshot is checked in).
"""

import json
import sqlite3
import sys
import unittest
from pathlib import Path

import release_migrations as release

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "infra/migrations"
EXPECTED = Path(__file__).with_name("d21_schema_fingerprint.json")


def current_schema() -> dict[str, str]:
    database = sqlite3.connect(":memory:")
    try:
        paths = sorted(MIGRATIONS.glob("*.sql"))
        for path in paths:
            table = release.SPECIAL_SKIP.get(path.name)
            if table and not database.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
                continue
            try:
                database.executescript(path.read_text(encoding="utf-8"))
            except sqlite3.Error as error:
                raise AssertionError(f"{path.name}: {error}") from error
        cursor = database.execute(
            "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
        )
        columns = [column[0] for column in cursor.description]
        rows = [dict(zip(columns, row)) for row in cursor]
        return {"lastMigration": paths[-1].name, "schemaFingerprint": release.schema_fingerprint(rows)}
    finally:
        database.close()


class SchemaFingerprintTests(unittest.TestCase):
    def test_migrations_apply_to_an_empty_database_and_match_the_committed_schema_hash(self):
        self.assertEqual(
            current_schema(),
            json.loads(EXPECTED.read_text(encoding="utf-8")),
            "schema changed: run python3 infra/scripts/test_d21_schema_fingerprint.py --update and commit the JSON",
        )


if __name__ == "__main__":
    if sys.argv[1:] == ["--update"]:
        EXPECTED.write_text(json.dumps(current_schema(), indent=2) + "\n", encoding="utf-8")
    else:
        unittest.main()
