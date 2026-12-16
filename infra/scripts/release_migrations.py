#!/usr/bin/env python3
"""Apply D1 migrations with an attested baseline, durable lock and checksum ledger.

This utility is intentionally fail-closed. Existing databases must first have a
reviewed baseline document under infra/release/baselines/<environment>.json.
The document is based on a read-only inspection of that exact database and includes
its schema fingerprint and every migration known to have been applied or explicitly
skipped. No database operation is attempted when that adoption record is missing.

A brand-new, empty D1 database has nothing to attest. For that case only,
``--emit-empty-baseline`` performs read-only queries, refuses unless the database holds no
schema objects, and writes the empty baseline document for human review and commit.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Protocol

from validate_release_manifest import (
    MANIFEST_PATH,
    MIGRATION_DIR,
    ManifestError,
    load_manifest,
    validate_manifest,
)


ROOT = Path(__file__).resolve().parents[2]
BASELINE_DIR = ROOT / "infra" / "release" / "baselines"
MIGRATION_TABLE = "naelao_release_migrations"
LOCK_TABLE = "naelao_release_migration_lock"
META_TABLE = "naelao_release_migration_meta"
SPECIAL_SKIP = {
    "0164_agentport_channel_message_refs.sql": "agentport_messages",
}
SPECIAL_SKIP_SCHEMA_DEPENDENCIES = {
    "0164_agentport_channel_message_refs.sql": {
        "reference_table": "agentport_channel_message_refs",
        "next_migration": "0229_agentport_sender_principal_refs.sql",
    },
}


# Objects introduced by migrations 0283-0320. A schema probe (not a source-history guess) proves they
# exist before Workers deploy; keep in step with the checked-in migrations when requiredSchemaVersion moves.
POST_0282_SCHEMA_EXPECTATIONS: dict[str, frozenset[str]] = {
    "scheduled_job_runs": frozenset({"run_id", "outcome_status", "attempt_receipt", "requested_by_user_id"}),
    "scheduled_jobs": frozenset({"created_by_user_id", "workflow_template_id"}),
    "workflow_templates": frozenset({"suits_roles_json", "required_apps_json", "declared_credits_per_run", "max_run_credits"}),
    "scheduled_job_dispatches": frozenset({"run_id", "attempt_receipt", "resolved_at"}),
    "kb_search_cache_freshness": frozenset({"tenant_id", "space_id", "generation"}),
    "assistant_channel_member_access": frozenset({"tenant_id", "space_id", "user_id", "channel", "status"}),
    "managed_service_offerings": frozenset({"id", "provider", "service_id", "resource_type"}),
    "managed_service_subscriptions": frozenset({"id", "tenant_id", "offering_id", "price_version"}),
    "managed_service_reconciliation_findings": frozenset({"id", "kind", "provider", "tenant_id"}),
    "managed_service_subscription_charges": frozenset({"id", "subscription_id", "tenant_id", "credits"}),
    "managed_execution_approvals": frozenset({"id", "tenant_id", "payload_sha256"}),
    "nemail_tenants": frozenset({"id", "org_id", "status", "sending_paused_reason"}),
    "nemail_inboxes": frozenset({"id", "nemail_tenant_id", "address", "sending_paused"}),
    "nemail_messages": frozenset({"id", "nemail_tenant_id", "inbox_id", "thread_id"}),
    "nemail_webhook_deliveries": frozenset({"id", "webhook_id", "event_id", "next_attempt_at"}),
    "agentport_naelao_email_tenants": frozenset({"tenant_id", "nemail_tenant_id"}),
    "managed_naelao_email_tenants": frozenset({"tenant_id", "nemail_tenant_id"}),
    "usage_events": frozenset({"metadata_json"}),
    "provider_event_dead_letters": frozenset({"id", "provider", "event_id", "body_sha256"}),
    "space_member_invitation_email_outbox": frozenset({"operation_id", "tenant_id", "space_id", "invitation_id", "recipient_hash", "encrypted_payload", "status", "provider_receipt_id"}),
    "llm_token_reservations": frozenset({"payer_user_id", "bot_owner_id", "group_id"}),
    "usage_events": frozenset({"payer_user_id", "bot_owner_id", "group_id"}),
    "space_chat_retention": frozenset({"space_id", "tenant_id", "retention_days", "sweep_attempted_at", "last_swept_at"}),
    "space_department_leads": frozenset({"tenant_id", "space_id", "department_id", "lead_end_user_id"}),
    "notification_preferences": frozenset({"space_id", "user_id", "tenant_id", "quiet_enabled", "digest_enabled", "digest_last_local_date"}),
    "bot_app_grants": frozenset({"tenant_id", "space_id", "app_key", "owner_user_id", "project_id", "level", "updated_by", "updated_at"}),
    "bot_app_grant_audit": frozenset({"tenant_id", "space_id", "app_key", "owner_user_id", "project_id", "previous_level", "level", "actor_id"}),
}


class ReleaseError(RuntimeError):
    pass


class D1(Protocol):
    def query(self, sql: str) -> list[dict[str, Any]]: ...

    def execute_file(self, sql: str) -> None: ...


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def validate_baseline_document(
    baseline: object,
    *,
    environment: str,
    database_id: str,
    manifest: dict,
) -> dict:
    if not isinstance(baseline, dict) or baseline.get("formatVersion") != 1:
        raise ReleaseError("legacy baseline attestation is missing or has an unsupported format")
    required_text = ("verifiedAt", "verifiedBy", "evidenceRef", "schemaFingerprint")
    if any(not isinstance(baseline.get(key), str) or not baseline[key].strip() for key in required_text):
        raise ReleaseError("baseline requires verifiedAt, verifiedBy, evidenceRef, and schemaFingerprint")
    if baseline.get("environment") != environment or baseline.get("databaseId") != database_id:
        raise ReleaseError("baseline environment or D1 database ID does not match this deployment")
    if not isinstance(baseline.get("manifestSha256"), str) or not re.fullmatch(
        r"[a-f0-9]{64}", baseline["manifestSha256"]
    ):
        raise ReleaseError("baseline manifestSha256 must be a lowercase SHA-256 digest")
    try:
        verified_at = datetime.fromisoformat(baseline["verifiedAt"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise ReleaseError("baseline verifiedAt must be an ISO-8601 timestamp") from exc
    if verified_at.tzinfo is None:
        raise ReleaseError("baseline verifiedAt must include a timezone")

    native_names = baseline.get("nativeMigrationNames")
    if not isinstance(native_names, list) or any(not isinstance(name, str) for name in native_names):
        raise ReleaseError("baseline nativeMigrationNames must be a list")
    if native_names != sorted(native_names) or len(native_names) != len(set(native_names)):
        raise ReleaseError("native D1 migration names in the baseline must be unique and ordered")
    if any(name not in {entry["filename"] for entry in manifest["migrations"]} for name in native_names):
        raise ReleaseError("native D1 migration history contains a filename absent from the manifest")

    entries = {entry["filename"]: entry["sha256"] for entry in manifest["migrations"]}
    records = baseline.get("migrations")
    if not isinstance(records, list):
        raise ReleaseError("baseline migrations must be an ordered list")
    names: list[str] = []
    for record in records:
        if not isinstance(record, dict):
            raise ReleaseError("each baseline migration must be an object")
        name, digest, status = record.get("filename"), record.get("sha256"), record.get("status")
        if name not in entries or digest != entries[name]:
            raise ReleaseError(f"baseline migration is absent from the manifest or has a different checksum: {name}")
        if status not in ("applied", "skipped"):
            raise ReleaseError(f"invalid baseline state for {name}; expected applied or skipped")
        if status == "skipped":
            if name not in SPECIAL_SKIP or record.get("reason") != f"legacy table {SPECIAL_SKIP[name]} was absent":
                raise ReleaseError(f"unapproved migration skip in baseline: {name}")
        elif record.get("reason") not in (None, ""):
            raise ReleaseError(f"applied migration must not have a skip reason: {name}")
        names.append(name)
    if names != sorted(names) or len(names) != len(set(names)):
        raise ReleaseError("baseline migrations must be unique and lexically ordered")
    if names and names != [entry["filename"] for entry in manifest["migrations"][: len(names)]]:
        raise ReleaseError("baseline must account for every migration through its last recorded migration")
    expected_baseline_version = Path(names[-1]).stem if names else None
    if baseline.get("attestedSchemaVersion") != expected_baseline_version:
        raise ReleaseError("baseline attestedSchemaVersion must match its last recorded migration")
    return baseline


def schema_fingerprint(rows: list[dict[str, Any]]) -> str:
    canonical = [
        {key: row.get(key) for key in ("type", "name", "tbl_name", "sql")}
        for row in sorted(rows, key=lambda item: (str(item.get("type")), str(item.get("name"))))
    ]
    return sha256_bytes(json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode())


def validate_ledger(rows: list[dict[str, Any]], manifest: dict) -> dict[str, dict[str, Any]]:
    entries = {entry["filename"]: entry["sha256"] for entry in manifest["migrations"]}
    ledger: dict[str, dict[str, Any]] = {}
    for row in rows:
        name = row.get("filename")
        if name not in entries:
            raise ReleaseError(f"database release ledger contains unknown migration: {name}")
        if row.get("sha256") != entries[name]:
            raise ReleaseError(f"applied migration checksum drift: {name}")
        status = row.get("status")
        if status not in ("applied", "skipped"):
            raise ReleaseError(f"database release ledger has an incomplete migration record: {name}")
        if status == "skipped":
            expected = f"legacy table {SPECIAL_SKIP.get(name, '')} was absent"
            if name not in SPECIAL_SKIP or row.get("reason") != expected:
                raise ReleaseError(f"database release ledger has an unapproved skipped migration: {name}")
        ledger[name] = row
    recorded = list(ledger)
    if recorded != sorted(recorded) or recorded != [entry["filename"] for entry in manifest["migrations"][: len(recorded)]]:
        raise ReleaseError("database release ledger is not a contiguous migration prefix")
    return ledger


def _extract_json(output: str) -> Any:
    try:
        return json.loads(output)
    except json.JSONDecodeError:
        for start, char in enumerate(output):
            if char not in "[{":
                continue
            try:
                return json.loads(output[start:])
            except json.JSONDecodeError:
                continue
    raise ReleaseError("Wrangler did not return parseable JSON for the D1 query")


def _result_rows(payload: Any) -> list[dict[str, Any]]:
    responses = payload if isinstance(payload, list) else [payload]
    rows: list[dict[str, Any]] = []
    for response in responses:
        if not isinstance(response, dict) or response.get("success") is False:
            raise ReleaseError("Wrangler reported a failed D1 statement")
        result_rows = response.get("results", [])
        if isinstance(result_rows, list):
            rows.extend(row for row in result_rows if isinstance(row, dict))
    return rows


@dataclass
class WranglerD1:
    database_id: str
    wrangler: list[str]
    environment: str
    run: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run

    def _execute(self, args: list[str]) -> Any:
        command = [*self.wrangler, "d1", "execute", self.database_id, "--remote", "--json", *args]
        result = self.run(command, cwd=ROOT, text=True, capture_output=True, check=False)
        if result.returncode:
            detail = result.stderr.strip()
            if not detail:
                # Wrangler may emit API/SQLite failures as JSON on stdout. Read only explicit
                # error fields so a partial query result cannot leak D1 row contents to CI logs.
                try:
                    payload = json.loads(result.stdout)
                except json.JSONDecodeError:
                    payload = None
                responses = payload if isinstance(payload, list) else [payload]
                errors = [
                    str(value.get("error") or value.get("message"))
                    for value in responses
                    if isinstance(value, dict) and (value.get("error") or value.get("message"))
                ]
                detail = "; ".join(errors)
            raise ReleaseError(detail or f"Wrangler exited {result.returncode}")
        return _extract_json(result.stdout)

    def query(self, sql: str) -> list[dict[str, Any]]:
        return _result_rows(self._execute(["--command", sql]))

    def execute_file(self, sql: str) -> None:
        with tempfile.NamedTemporaryFile("w", suffix=".sql", encoding="utf-8", delete=False) as handle:
            handle.write(sql)
            path = Path(handle.name)
        try:
            self._execute(["--file", str(path)])
        finally:
            path.unlink(missing_ok=True)


def _metadata(d1: D1) -> dict[str, str]:
    rows = d1.query(
        "SELECT name FROM sqlite_master WHERE type='table' "
        f"AND name IN ('{MIGRATION_TABLE}','{LOCK_TABLE}','{META_TABLE}') ORDER BY name"
    )
    return {row["name"]: "present" for row in rows if isinstance(row.get("name"), str)}


def _table_rows(d1: D1, table: str) -> list[dict[str, Any]]:
    if table not in (MIGRATION_TABLE, LOCK_TABLE, META_TABLE):
        raise ReleaseError("refusing to query a non-release table through _table_rows")
    return d1.query(f"SELECT * FROM {table}")


def bootstrap_ledger(d1: D1, baseline: dict, manifest: dict) -> None:
    native_table = d1.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'"
    )
    actual_native_names = []
    if native_table:
        actual_native_names = [
            row.get("name") for row in d1.query("SELECT name FROM d1_migrations ORDER BY id")
        ]
    if actual_native_names != baseline["nativeMigrationNames"]:
        raise ReleaseError("live d1_migrations history differs from the operator-attested baseline")
    schema_rows = d1.query(
        "SELECT type,name,tbl_name,sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
    )
    actual_fingerprint = schema_fingerprint(schema_rows)
    if actual_fingerprint != baseline["schemaFingerprint"]:
        raise ReleaseError("live D1 schema fingerprint differs from the operator-attested legacy baseline")

    statements = [
        f"CREATE TABLE IF NOT EXISTS {MIGRATION_TABLE} ("
        "filename TEXT PRIMARY KEY, sha256 TEXT NOT NULL, status TEXT NOT NULL "
        "CHECK(status IN ('applied','skipped')), reason TEXT, execution_id TEXT NOT NULL, "
        "applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
        f"CREATE TABLE IF NOT EXISTS {LOCK_TABLE} ("
        "lock_id TEXT PRIMARY KEY CHECK(lock_id='schema'), owner TEXT NOT NULL, "
        "acquired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_migration TEXT, last_error TEXT)",
        f"CREATE TABLE IF NOT EXISTS {META_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('environment',{sql_quote(baseline['environment'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('database_id',{sql_quote(baseline['databaseId'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('baseline_schema_fingerprint',{sql_quote(baseline['schemaFingerprint'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('baseline_evidence',{sql_quote(baseline['evidenceRef'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('baseline_verified_at',{sql_quote(baseline['verifiedAt'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('baseline_verified_by',{sql_quote(baseline['verifiedBy'])}) "
        "ON CONFLICT(key) DO NOTHING",
        f"INSERT INTO {META_TABLE}(key,value) VALUES('baseline_manifest_sha256',{sql_quote(baseline['manifestSha256'])}) "
        "ON CONFLICT(key) DO NOTHING",
    ]
    for record in baseline["migrations"]:
        statements.append(
            f"INSERT INTO {MIGRATION_TABLE}(filename,sha256,status,reason,execution_id) VALUES("
            f"{sql_quote(record['filename'])},{sql_quote(record['sha256'])},{sql_quote(record['status'])},"
            f"{sql_quote(record.get('reason') or '')},'baseline-adoption') ON CONFLICT(filename) DO NOTHING"
        )
    d1.execute_file(";\n".join(statements) + ";\n")


def verify_meta(d1: D1, environment: str, database_id: str) -> None:
    rows = _table_rows(d1, META_TABLE)
    metadata = {row.get("key"): row.get("value") for row in rows}
    if metadata.get("environment") != environment or metadata.get("database_id") != database_id:
        raise ReleaseError("release ledger belongs to a different environment or D1 database")


def inspect_lock_state(
    d1: D1,
    *,
    environment: str,
    database_id: str,
    required_migration: str,
) -> dict[str, Any]:
    """Read release lock and target migration receipt without writing to D1."""
    tables = _metadata(d1)
    if META_TABLE in tables:
        verify_meta(d1, environment, database_id)
    lock_rows = _table_rows(d1, LOCK_TABLE) if LOCK_TABLE in tables else []
    migration_rows = _table_rows(d1, MIGRATION_TABLE) if MIGRATION_TABLE in tables else []
    migration = next(
        (row for row in migration_rows if row.get("filename") == required_migration),
        None,
    )
    return {
        "environment": environment,
        "databaseId": database_id,
        "lock": lock_rows[0] if lock_rows else None,
        "requiredMigration": migration,
    }


def reconcile_stale_staging_lock(
    d1: D1,
    *,
    environment: str,
    database_id: str,
    required_migration: str,
    expected_owner: str,
    expected_last_error: str,
    expected_acquired_at: str,
) -> dict[str, Any]:
    """Clear one terminal failed staging lock only when its migration receipt is absent."""
    if environment != "staging":
        raise ReleaseError("stale lock reconciliation is restricted to staging")
    state = inspect_lock_state(
        d1,
        environment=environment,
        database_id=database_id,
        required_migration=required_migration,
    )
    lock = state["lock"]
    if lock is None:
        return {**state, "reconciled": False}
    expected = {
        "owner": expected_owner,
        "last_migration": required_migration,
        "last_error": expected_last_error,
        "acquired_at": expected_acquired_at,
    }
    if any(lock.get(field) != value for field, value in expected.items()):
        raise ReleaseError("staging D1 lock does not match the reviewed failed execution")
    if state["requiredMigration"] is not None:
        raise ReleaseError("failed migration has a durable ledger receipt; refusing lock reconciliation")
    # Migration SQL and its ledger receipt execute in one atomic D1 file. A missing receipt means
    # the failed 0312 attempt rolled back; the exact old owner is a completed failed Actions run.
    d1.execute_file(
        f"DELETE FROM {LOCK_TABLE} WHERE lock_id='schema' "
        f"AND owner={sql_quote(expected_owner)} "
        f"AND last_migration={sql_quote(required_migration)} "
        f"AND last_error={sql_quote(expected_last_error)} "
        f"AND acquired_at={sql_quote(expected_acquired_at)} "
        f"AND NOT EXISTS (SELECT 1 FROM {MIGRATION_TABLE} "
        f"WHERE filename={sql_quote(required_migration)});\n"
    )
    after = inspect_lock_state(
        d1,
        environment=environment,
        database_id=database_id,
        required_migration=required_migration,
    )
    if after["lock"] is not None:
        raise ReleaseError("conditional staging lock reconciliation did not remove the reviewed lock")
    return {**after, "reconciled": True, "previousOwner": expected_owner}


def reconcile_failed_staging_lock(d1: D1, *, environment: str, database_id: str) -> dict[str, Any]:
    """Clear a failed staging lock without naming a run: the lock's own values are the expected values.

    D21-03 (spec D21.M4.4). The lock must record a failure (`last_error` set) for the migration it names,
    and that migration must have no durable receipt. The DELETE is conditional on every value read here,
    so a lock that changed between the read and the delete is kept. Staging only.
    """
    if environment != "staging":
        raise ReleaseError("stale lock reconciliation is restricted to staging")
    state = inspect_lock_state(
        d1,
        environment=environment,
        database_id=database_id,
        required_migration="",
    )
    lock = state["lock"]
    if lock is None:
        return {**state, "reconciled": False}
    if not lock.get("last_error"):
        raise ReleaseError("staging D1 lock has no recorded failure; it may belong to a running execution")
    migration = lock.get("last_migration")
    if not migration:
        raise ReleaseError("staging D1 lock names no migration; inspect it by hand")
    receipt = next(
        (row for row in _table_rows(d1, MIGRATION_TABLE) if row.get("filename") == migration),
        None,
    ) if MIGRATION_TABLE in _metadata(d1) else None
    if receipt is not None:
        raise ReleaseError("failed migration has a durable ledger receipt; refusing lock reconciliation")
    d1.execute_file(
        f"DELETE FROM {LOCK_TABLE} WHERE lock_id='schema' "
        f"AND owner={sql_quote(lock['owner'])} "
        f"AND last_migration={sql_quote(migration)} "
        f"AND last_error={sql_quote(lock['last_error'])} "
        f"AND acquired_at={sql_quote(lock['acquired_at'])} "
        f"AND NOT EXISTS (SELECT 1 FROM {MIGRATION_TABLE} "
        f"WHERE filename={sql_quote(migration)});\n"
    )
    after = inspect_lock_state(
        d1,
        environment=environment,
        database_id=database_id,
        required_migration=migration,
    )
    if after["lock"] is not None:
        raise ReleaseError("conditional staging lock reconciliation did not remove the failed lock")
    return {**after, "reconciled": True, "previousOwner": lock["owner"]}


def acquire_lock(d1: D1, execution_id: str) -> None:
    d1.execute_file(
        f"INSERT INTO {LOCK_TABLE}(lock_id,owner) VALUES('schema',{sql_quote(execution_id)}) "
        "ON CONFLICT(lock_id) DO NOTHING;\n"
    )
    rows = d1.query(f"SELECT owner,last_migration FROM {LOCK_TABLE} WHERE lock_id='schema'")
    if not rows or rows[0].get("owner") != execution_id:
        owner = rows[0].get("owner") if rows else "unknown"
        raise ReleaseError(f"D1 migration lock is owned by {owner}; inspect the durable ledger before resuming")


def _touch_lock(d1: D1, execution_id: str, migration: str) -> None:
    d1.execute_file(
        f"UPDATE {LOCK_TABLE} SET last_migration={sql_quote(migration)},last_error=NULL "
        f"WHERE lock_id='schema' AND owner={sql_quote(execution_id)};\n"
    )


def _record_error(d1: D1, execution_id: str, error: str) -> None:
    safe_error = error[:1000]
    try:
        d1.execute_file(
            f"UPDATE {LOCK_TABLE} SET last_error={sql_quote(safe_error)} "
            f"WHERE lock_id='schema' AND owner={sql_quote(execution_id)};\n"
        )
    except Exception:
        pass


def _record_skipped(d1: D1, entry: dict, execution_id: str, reason: str) -> None:
    d1.execute_file(
        f"INSERT INTO {MIGRATION_TABLE}(filename,sha256,status,reason,execution_id) VALUES("
        f"{sql_quote(entry['filename'])},{sql_quote(entry['sha256'])},'skipped',{sql_quote(reason)},"
        f"{sql_quote(execution_id)});\n"
    )


def _prepare_skipped_migration_schema(d1: D1, migration_name: str, execution_id: str) -> None:
    """Keep a reviewed legacy data-copy skip compatible with later schema migrations.

    Migration 0164 copies/redacts legacy `agentport_messages` while also creating the
    metadata-only reference table used by 0229. If the old content table never existed,
    preserve that data-migration skip but install only the source migration's required
    schema/index statements so later additive migrations can proceed.
    """
    dependency = SPECIAL_SKIP_SCHEMA_DEPENDENCIES.get(migration_name)
    if not dependency:
        raise ReleaseError(f"no schema prerequisite is defined for skipped migration {migration_name}")
    reference_table = dependency["reference_table"]
    existing = d1.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=" + sql_quote(reference_table)
    )
    if existing:
        return

    sql = (MIGRATION_DIR / migration_name).read_text(encoding="utf-8")
    patterns = (
        r"CREATE TABLE IF NOT EXISTS agentport_channel_message_refs\s*\(.*?\);",
        r"CREATE INDEX IF NOT EXISTS idx_agentport_message_refs_thread\s+ON\s+agentport_channel_message_refs\([^;]+;",
        r"CREATE UNIQUE INDEX IF NOT EXISTS idx_agentport_action_receipts_authorization\s+ON\s+agentport_action_receipts\([^;]+;",
    )
    statements = []
    for pattern in patterns:
        match = re.search(pattern, sql, re.DOTALL)
        if not match:
            raise ReleaseError(f"skipped migration {migration_name} is missing a required schema prerequisite")
        statements.append(match.group(0))
    if not _table_exists(d1, "agentport_action_receipts"):
        raise ReleaseError("skipped migration 0164 requires agentport_action_receipts before installing its schema prerequisite")
    receipt = json.dumps({"schema": "empty_reference_table_v1", "executionId": execution_id}, sort_keys=True)
    statements.append(
        f"INSERT INTO {META_TABLE}(key,value) VALUES("
        f"{sql_quote(f'legacy_skip_schema:{migration_name}')},{sql_quote(receipt)}) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value;"
    )
    try:
        d1.execute_file("\n".join(statements) + "\n")
    except Exception as exc:
        raise ReleaseError(f"could not prepare dependent schema for skipped migration {migration_name}") from exc


def _table_exists(d1: D1, name: str) -> bool:
    rows = d1.query("SELECT name FROM sqlite_master WHERE type='table' AND name=" + sql_quote(name))
    return bool(rows)


def _required_schema_check(d1: D1, manifest: dict, ledger: dict[str, dict[str, Any]]) -> None:
    required = manifest["requiredSchemaVersion"] + ".sql"
    record = ledger.get(required)
    if not record or record.get("status") != "applied":
        raise ReleaseError(f"required schema version {manifest['requiredSchemaVersion']} is not recorded as applied")
    columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('billing_dunning_outbox')")
        if isinstance(row.get("name"), str)
    }
    expected = {"workflow_id", "tenant_id", "status", "next_attempt_at", "updated_at"}
    if not expected.issubset(columns):
        raise ReleaseError("required schema check failed for billing_dunning_outbox")
    queue_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('queue_health_checks')")
        if isinstance(row.get("name"), str)
    }
    queue_expected = {"triggered_at", "observed_at", "source", "status", "unavailable_reason", "metrics_json", "alert_count", "alerts_json"}
    if not queue_expected.issubset(queue_columns):
        raise ReleaseError("required schema check failed for queue_health_checks")
    auth_email_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('product_auth_email_outbox')")
        if isinstance(row.get("name"), str)
    }
    if "provider_receipt_id" not in auth_email_columns:
        raise ReleaseError("required schema check failed for product_auth_email_outbox")
    dunning_attempt_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('dunning_notification_attempts')")
        if isinstance(row.get("name"), str)
    }
    dunning_attempt_expected = {
        "tenant_id", "notification_id", "subscription_scope", "provider", "provider_outcome",
        "attempt_count", "last_http_status", "provider_receipt_id", "first_attempt_at",
        "last_attempt_at", "accepted_at", "updated_at",
    }
    if not dunning_attempt_expected.issubset(dunning_attempt_columns):
        raise ReleaseError("required schema check failed for dunning_notification_attempts")
    notification_delivery_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('notification_delivery_attempts')")
        if isinstance(row.get("name"), str)
    }
    notification_delivery_expected = {
        "tenant_id", "notification_id", "channel", "provider", "outcome", "attempt_count",
        "queue_attempts", "last_http_status", "provider_receipt_id", "failure_code",
        "first_attempt_at", "last_attempt_at", "accepted_at", "updated_at",
    }
    if not notification_delivery_expected.issubset(notification_delivery_columns):
        raise ReleaseError("required schema check failed for notification_delivery_attempts")
    deletion_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('kb_document_deletion_operations')")
        if isinstance(row.get("name"), str)
    }
    deletion_expected = {
        "operation_kind", "erasure_request_id", "cache_generation_to_purge",
        "cache_generation_next", "cache_cleanup_ids_json", "cache_cleanup_status",
    }
    if not deletion_expected.issubset(deletion_columns):
        raise ReleaseError("required schema check failed for kb_document_deletion_operations")
    erasure_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('gdpr_requests')")
        if isinstance(row.get("name"), str)
    }
    if "cache_cleanup_status" not in erasure_columns:
        raise ReleaseError("required schema check failed for gdpr_requests")
    extension_call_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('assistant_telnyx_extension_calls')")
        if isinstance(row.get("name"), str)
    }
    extension_call_expected = {"extension_installation_id", "handler_sha256"}
    if not extension_call_expected.issubset(extension_call_columns):
        raise ReleaseError("required schema check failed for assistant_telnyx_extension_calls")
    cleanup_operation_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('extension_provider_cleanup_operations')")
        if isinstance(row.get("name"), str)
    }
    cleanup_operation_expected = {
        "operation_id", "tenant_id", "space_id", "project_id", "installation_id", "connection_id",
        "provider", "account_id", "credential_name", "webhook_secret_name", "routing_keys_json", "status", "operation_kind",
    }
    if not cleanup_operation_expected.issubset(cleanup_operation_columns):
        raise ReleaseError("required schema check failed for extension_provider_cleanup_operations")
    message_ref_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('agentport_channel_message_refs')")
        if isinstance(row.get("name"), str)
    }
    if not {"id", "sender_principal_id"}.issubset(message_ref_columns):
        raise ReleaseError("required schema check failed for agentport_channel_message_refs")
    managed_cost_budget_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('managed_service_cost_budgets')")
        if isinstance(row.get("name"), str)
    }
    managed_cost_budget_expected = {"email_alerts_enabled", "email_recipient_kind"}
    if not managed_cost_budget_expected.issubset(managed_cost_budget_columns):
        raise ReleaseError("required schema check failed for managed_service_cost_budgets")
    managed_cost_email_columns = {
        row.get("name")
        for row in d1.query("PRAGMA table_info('managed_service_cost_budget_email_deliveries')")
        if isinstance(row.get("name"), str)
    }
    managed_cost_email_expected = {
        "id", "alert_id", "tenant_id", "space_id", "project_id", "user_id", "recipient_kind",
        "status", "attempts", "next_at", "lease_token", "lease_until", "last_error", "created_at",
        "updated_at", "accepted_at",
    }
    if not managed_cost_email_expected.issubset(managed_cost_email_columns):
        raise ReleaseError("required schema check failed for managed_service_cost_budget_email_deliveries")
    for table, expected_columns in POST_0282_SCHEMA_EXPECTATIONS.items():
        actual_columns = {
            row.get("name")
            for row in d1.query(f"PRAGMA table_info('{table}')")
            if isinstance(row.get("name"), str)
        }
        if not expected_columns.issubset(actual_columns):
            raise ReleaseError(f"required schema check failed for {table}")
    d1.execute_file(
        f"INSERT INTO {META_TABLE}(key,value) VALUES('current_schema_version',{sql_quote(manifest['requiredSchemaVersion'])}) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value;\n"
    )


def run_migrations(
    d1: D1,
    *,
    environment: str,
    database_id: str,
    execution_id: str,
    manifest: dict,
    baseline: dict | None,
    schema_probe: bool = True,
) -> str:
    if not execution_id or len(execution_id) > 160:
        raise ReleaseError("execution ID must be a non-empty value of at most 160 characters")
    metadata = _metadata(d1)
    if MIGRATION_TABLE not in metadata:
        if baseline is None:
            raise ReleaseError(
                f"legacy baseline adoption is required; create {BASELINE_DIR / (environment + '.json')} "
                "from a read-only inspection of this exact D1 database"
            )
        bootstrap_ledger(d1, baseline, manifest)
    verify_meta(d1, environment, database_id)
    acquire_lock(d1, execution_id)
    try:
        entries = manifest["migrations"]
        ledger = validate_ledger(_table_rows(d1, MIGRATION_TABLE), manifest)
        for migration_name, record in ledger.items():
            dependency = SPECIAL_SKIP_SCHEMA_DEPENDENCIES.get(migration_name)
            if not dependency or record.get("status") != "skipped":
                continue
            if _table_exists(d1, dependency["reference_table"]):
                continue
            dependent_record = ledger.get(dependency["next_migration"])
            if dependent_record and dependent_record.get("status") == "applied":
                raise ReleaseError(
                    f"skipped migration {migration_name} lost schema required by applied {dependency['next_migration']}"
                )
            _prepare_skipped_migration_schema(d1, migration_name, execution_id)
        for entry in entries[len(ledger) :]:
            name = entry["filename"]
            _touch_lock(d1, execution_id, name)
            if name in SPECIAL_SKIP:
                table = SPECIAL_SKIP[name]
                present = d1.query(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name=" + sql_quote(table)
                )
                if not present:
                    _prepare_skipped_migration_schema(d1, name, execution_id)
                    reason = f"legacy table {table} was absent"
                    _record_skipped(d1, entry, execution_id, reason)
                    ledger[name] = {**entry, "status": "skipped", "reason": reason}
                    continue
            migration_sql = (MIGRATION_DIR / name).read_text(encoding="utf-8")
            applied_record = (
                f"INSERT INTO {MIGRATION_TABLE}(filename,sha256,status,reason,execution_id) VALUES("
                f"{sql_quote(name)},{sql_quote(entry['sha256'])},'applied','',{sql_quote(execution_id)});"
            )
            # D1 file execution rolls the entire script back on failure, so the schema
            # mutation and checksum receipt are atomic and a retry begins at this migration.
            d1.execute_file(migration_sql.rstrip() + "\n" + applied_record + "\n")
            ledger[name] = {**entry, "status": "applied", "reason": ""}

        if schema_probe:
            _required_schema_check(d1, manifest, ledger)
        d1.execute_file(
            f"DELETE FROM {LOCK_TABLE} WHERE lock_id='schema' AND owner={sql_quote(execution_id)};\n"
        )
        return manifest["requiredSchemaVersion"]
    except Exception as exc:
        _record_error(d1, execution_id, str(exc))
        raise


def _load_baseline(path: Path, environment: str, database_id: str, manifest: dict) -> dict:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ReleaseError(f"legacy baseline adoption is required: cannot read {path}") from exc
    except json.JSONDecodeError as exc:
        raise ReleaseError(f"invalid legacy baseline JSON: {path}") from exc
    return validate_baseline_document(
        payload,
        environment=environment,
        database_id=database_id,
        manifest=manifest,
    )


def inspect_baseline(d1: D1, *, environment: str, database_id: str, manifest: dict) -> dict:
    """Collect read-only facts for an operator-authored baseline; never infers applied SQL."""
    schema_rows = d1.query(
        "SELECT type,name,tbl_name,sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
    )
    native_table = d1.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'"
    )
    native_names = []
    if native_table:
        native_names = [row.get("name") for row in d1.query("SELECT name FROM d1_migrations ORDER BY id")]
    legacy_message_table = d1.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='agentport_messages'"
    )
    return {
        "environment": environment,
        "databaseId": database_id,
        "manifestSha256": sha256_bytes(MANIFEST_PATH.read_bytes()),
        "requiredSchemaVersion": manifest["requiredSchemaVersion"],
        "schemaFingerprint": schema_fingerprint(schema_rows),
        "schemaObjectCount": len(schema_rows),
        "nativeMigrationNames": native_names,
        "agentportMessagesTablePresent": bool(legacy_message_table),
        "warning": "This read-only report does not infer which legacy SQL migrations were applied.",
    }


def build_empty_baseline(
    d1: D1,
    *,
    environment: str,
    database_id: str,
    manifest: dict,
    verified_by: str,
    evidence_ref: str,
    now: datetime | None = None,
) -> dict:
    """Build the baseline for a brand-new empty D1 database from read-only queries.

    Refuses unless the database has no schema objects (Cloudflare-internal ``_cf_*`` tables are
    tolerated and fingerprinted) and no native ``d1_migrations`` history, so it can never attest
    an existing database. The output still needs human review before it is committed.
    """
    if not verified_by.strip() or not evidence_ref.strip():
        raise ReleaseError("--verified-by and --evidence-ref are required to emit an empty baseline")
    schema_rows = d1.query(
        "SELECT type,name,tbl_name,sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"
    )
    unexpected = [
        str(row.get("name")) for row in schema_rows if not str(row.get("name", "")).startswith("_cf_")
    ]
    if unexpected:
        raise ReleaseError(
            "database is not empty; refusing to attest it as a fresh database. Existing objects: "
            + ", ".join(unexpected[:10])
            + (" ..." if len(unexpected) > 10 else "")
        )
    moment = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return {
        "formatVersion": 1,
        "environment": environment,
        "databaseId": database_id,
        "manifestSha256": sha256_bytes(MANIFEST_PATH.read_bytes()),
        "verifiedAt": moment.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "verifiedBy": verified_by.strip(),
        "evidenceRef": evidence_ref.strip(),
        "schemaFingerprint": schema_fingerprint(schema_rows),
        "attestedSchemaVersion": None,
        "nativeMigrationNames": [],
        "migrations": [],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--environment", choices=("staging", "production"), required=True)
    parser.add_argument("--database-id", required=True)
    parser.add_argument("--execution-id", default=os.environ.get("GITHUB_RUN_ID", ""))
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--wrangler", nargs="+", default=["npx", "wrangler"])
    parser.add_argument(
        "--inspect-baseline",
        action="store_true",
        help="read schema fingerprint and native D1 migration names without changing the database",
    )
    parser.add_argument(
        "--inspect-lock",
        action="store_true",
        help="read the release lock and requested migration receipt without changing D1",
    )
    parser.add_argument("--inspect-migration", default="", help="migration filename included by --inspect-lock")
    parser.add_argument("--reconcile-stale-staging-lock", action="store_true")
    parser.add_argument(
        "--reconcile-failed-staging-lock",
        action="store_true",
        help="clear a failed staging lock whose migration has no receipt (D21-03); needs no run id",
    )
    parser.add_argument("--expected-lock-owner", default="")
    parser.add_argument("--expected-last-error", default="")
    parser.add_argument("--expected-lock-acquired-at", default="")
    parser.add_argument(
        "--emit-empty-baseline",
        type=Path,
        metavar="PATH",
        help="read-only: write the baseline for a brand-new EMPTY database to PATH (never overwrites; "
        "refuses a database that holds any schema object)",
    )
    parser.add_argument("--verified-by", default="", help="operator identity recorded by --emit-empty-baseline")
    parser.add_argument("--evidence-ref", default="", help="change record recorded by --emit-empty-baseline")
    args = parser.parse_args()
    try:
        manifest = load_manifest()
        errors = validate_manifest(manifest)
        if errors:
            raise ReleaseError("; ".join(errors))
        d1 = WranglerD1(args.database_id, args.wrangler, args.environment)
        if args.reconcile_failed_staging_lock:
            state = reconcile_failed_staging_lock(d1, environment=args.environment, database_id=args.database_id)
            print(json.dumps(state, indent=2, sort_keys=True))
            return 0
        if args.reconcile_stale_staging_lock:
            state = reconcile_stale_staging_lock(
                d1,
                environment=args.environment,
                database_id=args.database_id,
                required_migration=args.inspect_migration,
                expected_owner=args.expected_lock_owner,
                expected_last_error=args.expected_last_error,
                expected_acquired_at=args.expected_lock_acquired_at,
            )
            print(json.dumps(state, indent=2, sort_keys=True))
            return 0
        if args.inspect_lock:
            state = inspect_lock_state(
                d1,
                environment=args.environment,
                database_id=args.database_id,
                required_migration=args.inspect_migration,
            )
            print(json.dumps(state, indent=2, sort_keys=True))
            if state["lock"]:
                raise ReleaseError("D1 migration lock exists; inspect its owner and ledger before resuming")
            return 0
        if args.inspect_baseline:
            print(json.dumps(inspect_baseline(
                d1,
                environment=args.environment,
                database_id=args.database_id,
                manifest=manifest,
            ), indent=2, sort_keys=True))
            return 0
        if args.emit_empty_baseline:
            document = build_empty_baseline(
                d1,
                environment=args.environment,
                database_id=args.database_id,
                manifest=manifest,
                verified_by=args.verified_by,
                evidence_ref=args.evidence_ref,
            )
            validate_baseline_document(
                document, environment=args.environment, database_id=args.database_id, manifest=manifest
            )
            args.emit_empty_baseline.parent.mkdir(parents=True, exist_ok=True)
            with args.emit_empty_baseline.open("x", encoding="utf-8") as handle:
                handle.write(json.dumps(document, indent=2, sort_keys=True) + "\n")
            print(f"wrote empty-database baseline to {args.emit_empty_baseline}; review it before committing")
            return 0
        baseline_path = args.baseline or (BASELINE_DIR / f"{args.environment}.json")
        # Do not contact Cloudflare until source integrity and the explicit first-run
        # adoption artifact have both been checked locally.
        if not baseline_path.exists():
            raise ReleaseError(
                f"legacy baseline adoption is required; missing {baseline_path}. "
                "No remote D1 migration was attempted."
            )
        baseline = _load_baseline(baseline_path, args.environment, args.database_id, manifest)
        schema_version = run_migrations(
            d1,
            environment=args.environment,
            database_id=args.database_id,
            execution_id=args.execution_id,
            manifest=manifest,
            baseline=baseline,
        )
    except (ManifestError, ReleaseError, OSError) as exc:
        print(f"release migration failed closed: {exc}", file=sys.stderr)
        return 1
    print(f"D1 release migration ledger verified through {schema_version} in {args.environment}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
