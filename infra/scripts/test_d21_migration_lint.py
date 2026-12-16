"""D21-07: migration lint (spec D21.M4.3). Fixtures are written to a temporary directory per test."""

import tempfile
import unittest
from pathlib import Path

import migration_lint as lint


class MigrationLintTests(unittest.TestCase):
    def write(self, directory, name, sql):
        (Path(directory) / name).write_text(sql, encoding="utf-8")

    def test_repository_migrations_pass_the_lint(self):
        self.assertEqual(lint.lint(), [])

    def test_duplicate_number_is_flagged_unless_allowlisted(self):
        self.assertEqual(lint.check_numbers(["0093_a.sql", "0093_b.sql"]),
                         ["duplicate migration number 0093: 0093_a.sql, 0093_b.sql"])
        self.assertEqual(lint.check_numbers(["0092_a.sql", "0092_b.sql"]), [])

    def test_bad_file_name_is_flagged(self):
        self.assertEqual(lint.check_numbers(["92_bad.sql"]), ["92_bad.sql: file name must be NNNN_snake_case.sql"])

    def test_new_drop_without_contract_metadata_fails(self):
        errors = lint.check_destructive("0400_new.sql", "ALTER TABLE t DROP COLUMN c;\n")
        self.assertEqual(len(errors), 1)
        self.assertIn("contract", errors[0])

    def test_new_drop_with_contract_metadata_passes(self):
        sql = "-- contract: release-2027-01 removes the last reader of t.c\nALTER TABLE t DROP COLUMN c;\n"
        self.assertEqual(lint.check_destructive("0400_new.sql", sql), [])

    def test_rename_column_without_contract_fails_and_additive_sql_passes(self):
        self.assertTrue(lint.check_destructive("0401_new.sql", "ALTER TABLE t RENAME COLUMN a TO b;"))
        self.assertEqual(lint.check_destructive("0402_new.sql", "CREATE TABLE x (id TEXT PRIMARY KEY);"), [])

    def test_grandfathered_legacy_file_is_not_rechecked(self):
        legacy = sorted(lint.GRANDFATHERED_DESTRUCTIVE)[0]
        self.assertEqual(lint.check_destructive(legacy, "DROP TABLE old;"), [])

    def test_lint_reads_a_directory_end_to_end(self):
        with tempfile.TemporaryDirectory() as directory:
            self.write(directory, "0500_ok.sql", "CREATE TABLE a (id TEXT);")
            self.write(directory, "0501_bad.sql", "DROP TABLE a;")
            errors = lint.lint(Path(directory))
            self.assertEqual(len(errors), 1)
            self.assertIn("0501_bad.sql", errors[0])


if __name__ == "__main__":
    unittest.main()
