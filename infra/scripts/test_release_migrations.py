import hashlib
import json
import re
import sqlite3
import subprocess
import unittest
from pathlib import Path

import release_migrations as release
from validate_release_manifest import MANIFEST_PATH, load_manifest


class MemoryD1:
    """Small atomic D1 substitute used only for release-runner unit tests."""

    def __init__(self, fail_on_migration=None):
        self.tables = set()
        self.meta = {}
        self.ledger = {}
        self.lock = None
        self.schema_rows = []
        self.fail_on_migration = fail_on_migration
        self.failed = False
        self.applied_sql = []
        self.queue_health_columns = ("triggered_at", "observed_at", "source", "status", "unavailable_reason", "metrics_json", "alert_count", "alerts_json")
        self.auth_email_columns = ("operation_id", "status", "provider_receipt_id")
        self.dunning_attempt_columns = (
            "tenant_id", "notification_id", "subscription_scope", "provider", "provider_outcome",
            "attempt_count", "last_http_status", "provider_receipt_id", "first_attempt_at",
            "last_attempt_at", "accepted_at", "updated_at",
        )
        self.notification_delivery_columns = (
            "tenant_id", "notification_id", "channel", "provider", "outcome", "attempt_count",
            "queue_attempts", "last_http_status", "provider_receipt_id", "failure_code",
            "first_attempt_at", "last_attempt_at", "accepted_at", "updated_at",
        )
        self.knowledge_deletion_columns = (
            "operation_kind", "erasure_request_id", "cache_generation_to_purge",
            "cache_generation_next", "cache_cleanup_ids_json", "cache_cleanup_status",
        )
        self.gdpr_request_columns = ("id", "tenant_id", "request_type", "cache_cleanup_status")
        self.extension_call_columns = ("extension_installation_id", "handler_sha256")
        self.cleanup_operation_columns = (
            "operation_id", "tenant_id", "space_id", "project_id", "installation_id", "connection_id",
            "provider", "account_id", "credential_name", "webhook_secret_name", "routing_keys_json", "status", "operation_kind",
        )
        self.managed_cost_budget_columns = ("email_alerts_enabled", "email_recipient_kind")
        self.managed_cost_email_delivery_columns = (
            "id", "alert_id", "tenant_id", "space_id", "project_id", "user_id", "recipient_kind", "status",
            "attempts", "next_at", "lease_token", "lease_until", "last_error", "created_at", "updated_at", "accepted_at",
        )
        self.agentport_message_ref_columns = ("id", "sender_principal_id")

    def query(self, sql):
        if "name IN (" in sql:
            return [{"name": name} for name in sorted(self.tables)]
        if "name NOT LIKE 'sqlite_%'" in sql:
            return self.schema_rows
        if "SELECT * FROM naelao_release_migration_meta" in sql:
            return [{"key": key, "value": value} for key, value in self.meta.items()]
        if "SELECT * FROM naelao_release_migrations" in sql:
            return list(self.ledger.values())
        if "SELECT * FROM naelao_release_migration_lock" in sql:
            return [self.lock.copy()] if self.lock else []
        if "SELECT owner,last_migration FROM naelao_release_migration_lock" in sql:
            return [self.lock.copy()] if self.lock else []
        if "SELECT name FROM sqlite_master WHERE type='table' AND name=" in sql:
            match = re.search(r"name='([^']+)'", sql)
            return [{"name": match.group(1)}] if match and match.group(1) in self.tables else []
        if sql.startswith("PRAGMA table_info('billing_dunning_outbox')"):
            return [{"name": name} for name in ("workflow_id", "tenant_id", "status", "next_attempt_at", "updated_at")]
        if sql.startswith("PRAGMA table_info('queue_health_checks')"):
            return [{"name": name} for name in self.queue_health_columns]
        if sql.startswith("PRAGMA table_info('product_auth_email_outbox')"):
            return [{"name": name} for name in self.auth_email_columns]
        if sql.startswith("PRAGMA table_info('dunning_notification_attempts')"):
            return [{"name": name} for name in self.dunning_attempt_columns]
        if sql.startswith("PRAGMA table_info('notification_delivery_attempts')"):
            return [{"name": name} for name in self.notification_delivery_columns]
        if sql.startswith("PRAGMA table_info('kb_document_deletion_operations')"):
            return [{"name": name} for name in self.knowledge_deletion_columns]
        if sql.startswith("PRAGMA table_info('gdpr_requests')"):
            return [{"name": name} for name in self.gdpr_request_columns]
        if sql.startswith("PRAGMA table_info('assistant_telnyx_extension_calls')"):
            return [{"name": name} for name in self.extension_call_columns]
        if sql.startswith("PRAGMA table_info('extension_provider_cleanup_operations')"):
            return [{"name": name} for name in self.cleanup_operation_columns]
        if sql.startswith("PRAGMA table_info('managed_service_cost_budgets')"):
            return [{"name": name} for name in self.managed_cost_budget_columns]
        if sql.startswith("PRAGMA table_info('managed_service_cost_budget_email_deliveries')"):
            return [{"name": name} for name in self.managed_cost_email_delivery_columns]
        if sql.startswith("PRAGMA table_info('agentport_channel_message_refs')"):
            return [{"name": name} for name in self.agentport_message_ref_columns]
        match = re.match(r"PRAGMA table_info\('([^']+)'\)", sql)
        if match and match.group(1) in release.POST_0282_SCHEMA_EXPECTATIONS:
            return [{"name": name} for name in sorted(release.POST_0282_SCHEMA_EXPECTATIONS[match.group(1)])]
        return []

    def execute_file(self, sql):
        if self.fail_on_migration and self.fail_on_migration in sql and not self.failed:
            self.failed = True
            raise release.ReleaseError("simulated D1 interruption")
        self.applied_sql.append(sql)
        for table in (release.MIGRATION_TABLE, release.LOCK_TABLE, release.META_TABLE):
            if f"CREATE TABLE IF NOT EXISTS {table}" in sql:
                self.tables.add(table)
        for key, value in re.findall(
            r"INSERT INTO naelao_release_migration_meta\(key,value\) VALUES\('([^']+)','((?:''|[^'])*)'\)", sql
        ):
            self.meta[key] = value.replace("''", "'")
        migration_match = re.search(
            r"INSERT INTO naelao_release_migrations\(filename,sha256,status,reason,execution_id\) VALUES\('([^']+)',\s*'([a-f0-9]{64})',\s*'(applied|skipped)',\s*'((?:''|[^'])*)',\s*'((?:''|[^'])*)'\)",
            sql,
        )
        if migration_match:
            name, digest, status, reason, execution_id = migration_match.groups()
            self.ledger[name] = {
                "filename": name,
                "sha256": digest,
                "status": status,
                "reason": reason.replace("''", "'"),
                "execution_id": execution_id.replace("''", "'"),
            }
        lock_match = re.search(r"VALUES\('schema','((?:''|[^'])*)'\)", sql)
        if lock_match and "INSERT INTO naelao_release_migration_lock" in sql and not self.lock:
            self.lock = {"owner": lock_match.group(1).replace("''", "'"), "last_migration": None}
        owner_match = re.search(r"owner='((?:''|[^'])*)'", sql)
        if self.lock and owner_match and owner_match.group(1).replace("''", "'") == self.lock["owner"]:
            last_migration = re.search(r"last_migration='([^']*)'", sql)
            if last_migration:
                self.lock["last_migration"] = last_migration.group(1)
        if self.lock and "DELETE FROM naelao_release_migration_lock" in sql:
            if "AND last_error=" not in sql:
                self.lock = None
            else:
                owner = re.search(r"AND owner='((?:''|[^'])*)'", sql)
                migration = re.search(r"AND last_migration='((?:''|[^'])*)'", sql)
                error = re.search(r"AND last_error='((?:''|[^'])*)'", sql)
                acquired = re.search(r"AND acquired_at='((?:''|[^'])*)'", sql)
                target_receipt = re.search(r"WHERE filename='((?:''|[^'])*)'", sql)
                expected = (
                    self.lock.get("owner") == (owner.group(1).replace("''", "'") if owner else None)
                    and self.lock.get("last_migration") == (migration.group(1) if migration else None)
                    and self.lock.get("last_error") == (error.group(1).replace("''", "'") if error else None)
                    and self.lock.get("acquired_at") == (acquired.group(1) if acquired else None)
                    and target_receipt is not None
                    and target_receipt.group(1) not in self.ledger
                )
                if expected:
                    self.lock = None


class SQLiteD1:
    """In-memory SQLite rehearsal backend for the release runner's fresh-schema path."""

    def __init__(self):
        self.connection = sqlite3.connect(":memory:")
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys=ON")

    def query(self, sql):
        cursor = self.connection.execute(sql)
        return [dict(row) for row in cursor.fetchall()] if cursor.description else []

    def execute_file(self, sql):
        try:
            self.connection.executescript("BEGIN IMMEDIATE;\n" + sql + "\nCOMMIT;")
        except Exception:
            if self.connection.in_transaction:
                self.connection.rollback()
            raise

    def close(self):
        self.connection.close()


class ReleaseMigrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = load_manifest()
        cls.entries = cls.manifest["migrations"]

    def baseline(self, entries, environment="staging", database_id="db-1", fingerprint=None):
        return {
            "formatVersion": 1,
            "environment": environment,
            "databaseId": database_id,
            "manifestSha256": hashlib.sha256(MANIFEST_PATH.read_bytes()).hexdigest(),
            "verifiedAt": "2026-11-12T12:00:00Z",
            "verifiedBy": "release-operator",
            "evidenceRef": "change-record-123",
            "schemaFingerprint": fingerprint or release.schema_fingerprint([]),
            "attestedSchemaVersion": Path(entries[-1]["filename"]).stem if entries else None,
            "nativeMigrationNames": [],
            "migrations": entries,
        }

    def test_requires_exact_environment_and_database_for_baseline(self):
        baseline = self.baseline([])
        with self.assertRaisesRegex(release.ReleaseError, "environment or D1 database ID"):
            release.validate_baseline_document(
                baseline,
                environment="production",
                database_id="db-1",
                manifest=self.manifest,
            )

    def test_inspect_lock_state_reads_owner_and_target_migration_without_writes(self):
        d1 = MemoryD1()
        d1.tables.update((release.META_TABLE, release.MIGRATION_TABLE, release.LOCK_TABLE))
        d1.meta.update({"environment": "staging", "database_id": "db-1"})
        d1.lock = {
            "lock_id": "schema", "owner": "Deploy (launch stack)-46462688813",
            "last_migration": "0312_usage_events_token_split.sql",
            "last_error": "Wrangler exited 1", "acquired_at": "2026-11-30 16:30:00",
        }
        state = release.inspect_lock_state(
            d1,
            environment="staging",
            database_id="db-1",
            required_migration="0312_usage_events_token_split.sql",
        )
        self.assertEqual(state["lock"]["owner"], "Deploy (launch stack)-46462688813")
        self.assertIsNone(state["requiredMigration"])
        self.assertFalse(d1.applied_sql)

    def test_reconcile_stale_staging_lock_requires_exact_owner_and_absent_receipt(self):
        d1 = MemoryD1()
        d1.tables.update((release.META_TABLE, release.MIGRATION_TABLE, release.LOCK_TABLE))
        d1.meta.update({"environment": "staging", "database_id": "db-1"})
        d1.lock = {
            "lock_id": "schema", "owner": "Deploy (launch stack)-46462688813",
            "last_migration": "0312_usage_events_token_split.sql",
            "last_error": "Wrangler exited 1", "acquired_at": "2026-11-30 16:31:31",
        }
        state = release.reconcile_stale_staging_lock(
            d1,
            environment="staging",
            database_id="db-1",
            required_migration="0312_usage_events_token_split.sql",
            expected_owner="Deploy (launch stack)-46462688813",
            expected_last_error="Wrangler exited 1",
            expected_acquired_at="2026-11-30 16:31:31",
        )
        self.assertTrue(state["reconciled"])
        self.assertIsNone(state["lock"])
        self.assertEqual(len(d1.applied_sql), 1)

        d1 = MemoryD1()
        d1.tables.update((release.META_TABLE, release.MIGRATION_TABLE, release.LOCK_TABLE))
        d1.meta.update({"environment": "staging", "database_id": "db-1"})
        d1.lock = {
            "lock_id": "schema", "owner": "other-run", "last_migration": "0312_usage_events_token_split.sql",
            "last_error": "Wrangler exited 1", "acquired_at": "2026-11-30 16:31:31",
        }
        with self.assertRaisesRegex(release.ReleaseError, "does not match"):
            release.reconcile_stale_staging_lock(
                d1,
                environment="staging",
                database_id="db-1",
                required_migration="0312_usage_events_token_split.sql",
                expected_owner="Deploy (launch stack)-46462688813",
                expected_last_error="Wrangler exited 1",
                expected_acquired_at="2026-11-30 16:31:31",
            )
        self.assertEqual(d1.lock["owner"], "other-run")
        self.assertFalse(d1.applied_sql)

        d1.lock["owner"] = "Deploy (launch stack)-46462688813"
        d1.ledger["0312_usage_events_token_split.sql"] = {
            "filename": "0312_usage_events_token_split.sql",
            "sha256": "a" * 64,
            "status": "applied",
            "execution_id": "prior-run",
        }
        with self.assertRaisesRegex(release.ReleaseError, "durable ledger receipt"):
            release.reconcile_stale_staging_lock(
                d1,
                environment="staging",
                database_id="db-1",
                required_migration="0312_usage_events_token_split.sql",
                expected_owner="Deploy (launch stack)-46462688813",
                expected_last_error="Wrangler exited 1",
                expected_acquired_at="2026-11-30 16:31:31",
            )
        self.assertIsNotNone(d1.lock)
        self.assertFalse(d1.applied_sql)

    def test_wrangler_stdout_error_is_reported_without_partial_d1_rows(self):
        result = subprocess.CompletedProcess(
            args=["wrangler"],
            returncode=1,
            stdout=json.dumps([{
                "success": False,
                "error": "D1_ERROR: duplicate column name: input_tokens",
                "results": [{"email": "private@example.test"}],
            }]),
            stderr="",
        )
        d1 = release.WranglerD1(
            database_id="db-test",
            wrangler=["wrangler"],
            environment="staging",
            run=lambda *_args, **_kwargs: result,
        )
        with self.assertRaisesRegex(release.ReleaseError, "duplicate column name: input_tokens") as caught:
            d1.query("SELECT email FROM users")
        self.assertNotIn("private@example.test", str(caught.exception))

    def test_empty_database_baseline_is_emitted_only_for_an_empty_database(self):
        d1 = SQLiteD1()
        try:
            document = release.build_empty_baseline(
                d1, environment="production", database_id="db-new", manifest=self.manifest,
                verified_by="owner", evidence_ref="change-1",
            )
            release.validate_baseline_document(
                document, environment="production", database_id="db-new", manifest=self.manifest
            )
            self.assertEqual(document["migrations"], [])
            self.assertIsNone(document["attestedSchemaVersion"])
            self.assertEqual(document["schemaFingerprint"], release.schema_fingerprint([]))
            with self.assertRaisesRegex(release.ReleaseError, "required"):
                release.build_empty_baseline(
                    d1, environment="production", database_id="db-new", manifest=self.manifest,
                    verified_by="", evidence_ref="",
                )
            d1.connection.execute("CREATE TABLE spaces(id TEXT)")
            with self.assertRaisesRegex(release.ReleaseError, "not empty"):
                release.build_empty_baseline(
                    d1, environment="production", database_id="db-new", manifest=self.manifest,
                    verified_by="owner", evidence_ref="change-1",
                )
        finally:
            d1.close()

    def test_rejects_baseline_checksum_drift(self):
        first = dict(self.entries[0], sha256="0" * 64, status="applied")
        with self.assertRaisesRegex(release.ReleaseError, "different checksum"):
            release.validate_baseline_document(
                self.baseline([first]),
                environment="staging",
                database_id="db-1",
                manifest=self.manifest,
            )

    def test_baseline_requires_an_ordered_contiguous_prefix(self):
        second = dict(self.entries[1], status="applied")
        with self.assertRaisesRegex(release.ReleaseError, "account for every migration"):
            release.validate_baseline_document(
                self.baseline([second]),
                environment="staging",
                database_id="db-1",
                manifest=self.manifest,
            )

    def test_fresh_sqlite_rehearsal_applies_the_full_manifest_and_required_schema(self):
        d1 = SQLiteD1()
        try:
            version = release.run_migrations(
                d1,
                environment="staging",
                database_id="fresh-sqlite-rehearsal",
                execution_id="fresh-sqlite-rehearsal-run",
                manifest=self.manifest,
                baseline=self.baseline([], database_id="fresh-sqlite-rehearsal"),
            )
            self.assertEqual(version, self.manifest["requiredSchemaVersion"])
            ledger = d1.query("SELECT status,COUNT(*) AS count FROM naelao_release_migrations GROUP BY status")
            self.assertEqual(ledger, [{"status": "applied", "count": len(self.entries)}])
            self.assertEqual(d1.query("PRAGMA foreign_key_check"), [])
            self.assertEqual(d1.query("SELECT COUNT(*) AS count FROM managed_service_cost_budget_email_deliveries"),
                [{"count": 0}])
        finally:
            d1.close()

    def test_legacy_agentport_data_skip_keeps_later_reference_schema_migrations_runnable(self):
        d1 = SQLiteD1()
        try:
            skip_index = next(
                index for index, entry in enumerate(self.entries)
                if entry["filename"] == "0164_agentport_channel_message_refs.sql"
            )
            prior_entries = self.entries[:skip_index]
            prior_manifest = {
                **self.manifest,
                "migrations": prior_entries,
                "requiredSchemaVersion": Path(prior_entries[-1]["filename"]).stem,
            }
            release.run_migrations(
                d1,
                environment="staging",
                database_id="legacy-sqlite-rehearsal",
                execution_id="legacy-prefix-rehearsal",
                manifest=prior_manifest,
                baseline=self.baseline([], database_id="legacy-sqlite-rehearsal"),
                schema_probe=False,
            )
            d1.execute_file("DROP TABLE agentport_messages;\n")

            version = release.run_migrations(
                d1,
                environment="staging",
                database_id="legacy-sqlite-rehearsal",
                execution_id="legacy-continuation-rehearsal",
                manifest=self.manifest,
                baseline=None,
            )
            self.assertEqual(version, self.manifest["requiredSchemaVersion"])
            skipped = d1.query(
                "SELECT status,reason FROM naelao_release_migrations WHERE filename='0164_agentport_channel_message_refs.sql'"
            )
            self.assertEqual(skipped, [{"status": "skipped", "reason": "legacy table agentport_messages was absent"}])
            ref_columns = {row["name"] for row in d1.query("PRAGMA table_info('agentport_channel_message_refs')")}
            self.assertIn("sender_principal_id", ref_columns)
            repair = d1.query("SELECT value FROM naelao_release_migration_meta WHERE key='legacy_skip_schema:0164_agentport_channel_message_refs.sql'")
            self.assertEqual(
                json.loads(repair[0]["value"]),
                {"schema": "empty_reference_table_v1", "executionId": "legacy-continuation-rehearsal"},
            )
        finally:
            d1.close()

    def test_prior_agentport_skip_repairs_missing_prerequisite_before_later_migrations(self):
        d1 = SQLiteD1()
        try:
            skip_index = next(
                index for index, entry in enumerate(self.entries)
                if entry["filename"] == "0164_agentport_channel_message_refs.sql"
            )
            prior_entries = self.entries[:skip_index]
            for entry in prior_entries:
                d1.execute_file((release.MIGRATION_DIR / entry["filename"]).read_text(encoding="utf-8"))
            d1.execute_file("DROP TABLE agentport_messages;\n")
            legacy_skip = {
                **self.entries[skip_index],
                "status": "skipped",
                "reason": "legacy table agentport_messages was absent",
            }
            baseline_entries = [
                {**entry, "status": "applied"} for entry in prior_entries
            ] + [legacy_skip]
            schema_rows = d1.query(
                "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
            )
            baseline = self.baseline(
                baseline_entries,
                database_id="prior-legacy-sqlite-rehearsal",
                fingerprint=release.schema_fingerprint(schema_rows),
            )

            version = release.run_migrations(
                d1,
                environment="staging",
                database_id="prior-legacy-sqlite-rehearsal",
                execution_id="prior-legacy-continuation",
                manifest=self.manifest,
                baseline=baseline,
            )
            self.assertEqual(version, self.manifest["requiredSchemaVersion"])
            self.assertIn(
                "sender_principal_id",
                {row["name"] for row in d1.query("PRAGMA table_info('agentport_channel_message_refs')")},
            )
            receipt = d1.query(
                "SELECT value FROM naelao_release_migration_meta WHERE key='legacy_skip_schema:0164_agentport_channel_message_refs.sql'"
            )
            self.assertEqual(json.loads(receipt[0]["value"]), {
                "schema": "empty_reference_table_v1", "executionId": "prior-legacy-continuation",
            })
        finally:
            d1.close()

    def test_only_the_reviewed_legacy_agentport_skip_is_allowed(self):
        through_0164 = next(i for i, item in enumerate(self.entries) if item["filename"].startswith("0164_"))
        baseline_entries = [dict(item, status="applied") for item in self.entries[: through_0164 + 1]]
        baseline_entries[-1]["status"] = "skipped"
        baseline_entries[-1]["reason"] = "legacy table agentport_messages was absent"
        release.validate_baseline_document(
            self.baseline(baseline_entries),
            environment="staging",
            database_id="db-1",
            manifest=self.manifest,
        )
        baseline_entries[-1]["reason"] = "we skipped it"
        with self.assertRaisesRegex(release.ReleaseError, "unapproved migration skip"):
            release.validate_baseline_document(
                self.baseline(baseline_entries),
                environment="staging",
                database_id="db-1",
                manifest=self.manifest,
            )

    def test_database_ledger_rejects_modified_historical_sql(self):
        first = self.entries[0]
        row = {**first, "status": "applied", "reason": ""}
        altered = dict(self.manifest)
        altered["migrations"] = [dict(first, sha256="f" * 64), *self.entries[1:]]
        with self.assertRaisesRegex(release.ReleaseError, "checksum drift"):
            release.validate_ledger([row], altered)

    def test_required_schema_probe_checks_migrations_0283_through_0310(self):
        d1 = SQLiteD1()
        original = d1.query
        d1.query = lambda sql: [] if "table_info('provider_event_dead_letters')" in sql else original(sql)
        try:
            with self.assertRaisesRegex(release.ReleaseError, "provider_event_dead_letters"):
                release.run_migrations(
                    d1, environment="staging", database_id="db-1", execution_id="probe-0310",
                    manifest=self.manifest, baseline=self.baseline([], database_id="db-1"),
                )
        finally:
            d1.close()

    def test_required_schema_probe_checks_provider_receipt_storage(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        d1 = MemoryD1()
        d1.auth_email_columns = ("operation_id", "status")
        with self.assertRaisesRegex(release.ReleaseError, "product_auth_email_outbox"):
            release._required_schema_check(d1, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_cleanup_generation_migration_preserves_history_without_replaying_unknown_legacy_credentials(self):
        root = Path(__file__).resolve().parents[2]
        connection = sqlite3.connect(":memory:")
        try:
            connection.executescript((root / "infra/migrations/0240_extension_provider_revocation_outcomes.sql").read_text())
            connection.execute("""INSERT INTO extension_provider_revocation_outcomes
                (tenant_id,space_id,project_id,installation_id,connection_id,provider,requested_by,status,attempt_count,
                 last_attempt_at,action_code,last_error_code,created_at,updated_at,completed_at)
                VALUES ('tenant-a','space-a','project-a','instance-a','connection-a','telegram','owner-a','pending',2,
                        '2026-11-12T00:00:00Z',NULL,'provider_revoke_outcome_unknown','2026-11-12T00:00:00Z',
                        '2026-11-12T00:00:00Z',NULL)""")
            connection.execute("""INSERT INTO extension_provider_revocation_outcomes
                (tenant_id,space_id,project_id,installation_id,connection_id,provider,requested_by,status,attempt_count,
                 action_code,last_error_code,created_at,updated_at,completed_at)
                VALUES ('tenant-a','space-a','project-a','instance-b','connection-b','slack','owner-a','complete',1,
                        'slack_token_revoked',NULL,'2026-11-12T00:00:00Z','2026-11-12T00:00:00Z','2026-11-12T00:00:00Z')""")
            connection.executescript((root / "infra/migrations/0241_extension_provider_cleanup_generations.sql").read_text())
            connection.executescript((root / "infra/migrations/0242_extension_provider_cleanup_operation_kinds.sql").read_text())
            pending = connection.execute("SELECT operation_id,status,credential_name,action_code,last_error_code,operation_kind FROM extension_provider_cleanup_operations WHERE installation_id='instance-a'").fetchone()
            completed = connection.execute("SELECT status,action_code,last_error_code FROM extension_provider_cleanup_operations WHERE installation_id='instance-b'").fetchone()
            self.assertEqual(pending, ("legacy:tenant-a:space-a:instance-a:connection-a", "not_supported", "", "legacy_generation_unknown", "legacy_cleanup_generation_unknown", "cleanup"))
            self.assertEqual(completed, ("complete", "slack_token_revoked", None))
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM extension_provider_revocation_outcomes").fetchone()[0], 2)
            setup_operation = ("setup-one", "tenant-a", "space-a", "project-a", "instance-c", "connection-c", "telegram", "bot-1", "owner-a",
                               "token-generation-one", "secret-generation-one", "[]", "pending", 0, "2026-11-13T00:00:00Z", "2026-11-13T00:00:00Z", "setup")
            duplicate_account_setup = (*setup_operation[:4], "instance-d", "connection-d", *setup_operation[6:])
            connection.execute("""INSERT INTO extension_provider_cleanup_operations
                (operation_id,tenant_id,space_id,project_id,installation_id,connection_id,provider,account_id,requested_by,
                 credential_name,webhook_secret_name,routing_keys_json,status,attempt_count,created_at,updated_at,operation_kind)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", setup_operation)
            with self.assertRaises(sqlite3.IntegrityError):
                connection.execute("""INSERT INTO extension_provider_cleanup_operations
                    (operation_id,tenant_id,space_id,project_id,installation_id,connection_id,provider,account_id,requested_by,
                     credential_name,webhook_secret_name,routing_keys_json,status,attempt_count,created_at,updated_at,operation_kind)
                    VALUES('setup-two',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", duplicate_account_setup[1:])
            connection.execute("UPDATE extension_provider_cleanup_operations SET status='complete' WHERE operation_id='setup-one'")
            connection.execute("""INSERT INTO extension_provider_cleanup_operations
                (operation_id,tenant_id,space_id,project_id,installation_id,connection_id,provider,account_id,requested_by,
                 credential_name,webhook_secret_name,routing_keys_json,status,attempt_count,created_at,updated_at,operation_kind)
                VALUES('setup-two',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", duplicate_account_setup[1:])
        finally:
            connection.close()

    def test_required_schema_probe_checks_dunning_provider_outcome_storage(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.dunning_attempt_columns = ("tenant_id", "notification_id", "provider_outcome")
        with self.assertRaisesRegex(release.ReleaseError, "dunning_notification_attempts"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_general_notification_delivery_outcomes(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.notification_delivery_columns = ("tenant_id", "notification_id", "outcome")
        with self.assertRaisesRegex(release.ReleaseError, "notification_delivery_attempts"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_durable_queue_health_history(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        d1 = MemoryD1()
        release._required_schema_check(d1, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)
        self.assertIn("current_schema_version", d1.meta)

        incomplete = MemoryD1()
        incomplete.queue_health_columns = ("triggered_at", "status")
        with self.assertRaisesRegex(release.ReleaseError, "queue_health_checks"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_durable_cache_erasure_state(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.knowledge_deletion_columns = ("operation_kind", "cache_cleanup_status")
        with self.assertRaisesRegex(release.ReleaseError, "kb_document_deletion_operations"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

        incomplete = MemoryD1()
        incomplete.gdpr_request_columns = ("id", "status")
        with self.assertRaisesRegex(release.ReleaseError, "gdpr_requests"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_phone_extension_installation_attribution(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.extension_call_columns = ("id", "binding_id")
        with self.assertRaisesRegex(release.ReleaseError, "assistant_telnyx_extension_calls"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_generation_scoped_provider_cleanup_receipts(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.cleanup_operation_columns = ("operation_id", "status", "credential_name")
        with self.assertRaisesRegex(release.ReleaseError, "extension_provider_cleanup_operations"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_agentport_sender_principal_reference_column(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        incomplete = MemoryD1()
        incomplete.agentport_message_ref_columns = ("id",)
        with self.assertRaisesRegex(release.ReleaseError, "agentport_channel_message_refs"):
            release._required_schema_check(incomplete, {**self.manifest, "requiredSchemaVersion": Path(required).stem}, ledger)

    def test_required_schema_probe_checks_opt_in_managed_cost_email_storage(self):
        required = self.entries[-1]["filename"]
        ledger = {required: {**self.entries[-1], "status": "applied"}}
        manifest = {**self.manifest, "requiredSchemaVersion": Path(required).stem}

        incomplete_budget = MemoryD1()
        incomplete_budget.managed_cost_budget_columns = ("id",)
        with self.assertRaisesRegex(release.ReleaseError, "managed_service_cost_budgets"):
            release._required_schema_check(incomplete_budget, manifest, ledger)

        incomplete_outbox = MemoryD1()
        incomplete_outbox.managed_cost_email_delivery_columns = ("id", "alert_id", "status")
        with self.assertRaisesRegex(release.ReleaseError, "managed_service_cost_budget_email_deliveries"):
            release._required_schema_check(incomplete_outbox, manifest, ledger)

    def test_interrupted_run_resumes_from_next_atomic_migration(self):
        small = {
            **self.manifest,
            "migrations": self.entries[:2],
            "requiredSchemaVersion": Path(self.entries[1]["filename"]).stem,
        }
        d1 = MemoryD1(fail_on_migration="CREATE TABLE IF NOT EXISTS orgs")
        baseline = self.baseline([], fingerprint=release.schema_fingerprint([]))
        with self.assertRaisesRegex(release.ReleaseError, "simulated D1 interruption"):
            release.run_migrations(
                d1,
                environment="staging",
                database_id="db-1",
                execution_id="run-77",
                manifest=small,
                baseline=baseline,
                schema_probe=False,
            )
        self.assertIn(self.entries[0]["filename"], d1.ledger)
        self.assertNotIn(self.entries[1]["filename"], d1.ledger)
        self.assertEqual(d1.lock["owner"], "run-77")

        version = release.run_migrations(
            d1,
            environment="staging",
            database_id="db-1",
            execution_id="run-77",
            manifest=small,
            baseline=baseline,
            schema_probe=False,
        )
        self.assertEqual(version, Path(self.entries[1]["filename"]).stem)
        self.assertEqual(len(d1.ledger), 2)
        self.assertIsNone(d1.lock)

    def test_lock_held_by_another_run_blocks_mutation(self):
        d1 = MemoryD1()
        d1.tables.update({release.MIGRATION_TABLE, release.LOCK_TABLE, release.META_TABLE})
        d1.meta = {"environment": "staging", "database_id": "db-1"}
        d1.lock = {"owner": "older-run", "last_migration": "0001_users.sql"}
        with self.assertRaisesRegex(release.ReleaseError, "owned by older-run"):
            release.acquire_lock(d1, "new-run")


if __name__ == "__main__":
    unittest.main()
