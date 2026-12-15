import { applyMigrations, type SqlStorage } from "@naelao/db";
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { SPACE_DO_MIGRATIONS } from "./SpaceDO";

describe("SpaceDO migration replay", () => {
  it("keeps membership authority revisions monotonic across role change, removal and re-add", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role,joined_at) VALUES(?,?,?,?)", "space-a", "user-a", "member", "now");
    expect(storage.sql.exec("SELECT revision FROM membership_authority_revisions WHERE scope_type='space' AND scope_id='space-a' AND user_id='user-a'").toArray())
      .toEqual([{ revision: 1 }]);
    storage.sql.exec("UPDATE space_members SET role='admin' WHERE space_id='space-a' AND user_id='user-a'");
    expect(storage.sql.exec("SELECT revision FROM membership_authority_revisions WHERE scope_type='space' AND scope_id='space-a' AND user_id='user-a'").toArray())
      .toEqual([{ revision: 2 }]);
    storage.sql.exec("DELETE FROM space_members WHERE space_id='space-a' AND user_id='user-a'");
    expect(storage.sql.exec("SELECT revision FROM membership_authority_revisions WHERE scope_type='space' AND scope_id='space-a' AND user_id='user-a'").toArray())
      .toEqual([{ revision: 3 }]);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role,joined_at) VALUES(?,?,?,?)", "space-a", "user-a", "admin", "later");
    expect(storage.sql.exec("SELECT revision FROM membership_authority_revisions WHERE scope_type='space' AND scope_id='space-a' AND user_id='user-a'").toArray())
      .toEqual([{ revision: 4 }]);

    storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by) VALUES(?,?,?,?)", "project-a", "space-a", "Project", "user-a");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role,assistant_mode,added_at) VALUES(?,?,?,?,?)", "project-a", "user-a", "editor", "inherit", "now");
    storage.sql.exec("UPDATE project_members SET assistant_mode='read_only' WHERE project_id='project-a' AND user_id='user-a'");
    expect(storage.sql.exec("SELECT revision FROM membership_authority_revisions WHERE scope_type='project' AND scope_id='project-a' AND user_id='user-a'").toArray())
      .toEqual([{ revision: 2 }]);
  });

  it("adds archive coverage metadata without changing existing verified archive rows", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version < 144));
    storage.sql.exec(`INSERT INTO space_archive_records(archive_id,tenant_id,space_id,request_id,kind,status,object_key,
      schema_version,checksum,plaintext_bytes,row_counts_json,object_refs_json,selection_fingerprint,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, "archive-before-coverage", "tenant", "space", "request", "full", "verified",
      "space-archives/tenant/space/archive.enc", 1, "a".repeat(64), 12, "{}", "[]", null, "owner", "2026-01-01T00:00:00.000Z");
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec<{ coverage_json: string; status: string }>(
      "SELECT coverage_json,status FROM space_archive_records WHERE archive_id='archive-before-coverage'").toArray())
      .toEqual([{ coverage_json: "{}", status: "verified" }]);
  });

  it("backfills immutable releases onto existing extension installations and leaves legacy records readable", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version < 103));
    const pinnedManifest = JSON.stringify({ id: "ext-pinned", bundle: { version: "1.0.0" }, marker: "release-one" });
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
      "ext-pinned", pinnedManifest, "owner", "2026-01-01", "2026-01-01");
    storage.sql.exec("INSERT INTO extension_releases(extension_id,version,manifest_json,artifact_sha256,host_signature,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
      "ext-pinned", "1.0.0", pinnedManifest, "a".repeat(64), "sig", "owner", "2026-01-01");
    storage.sql.exec("INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,owner_key,installed_by,status,installed_at,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      "install-pinned", "ext-pinned", "tenant", "space", "project", null, "PROJECT_BOUND", "default", "owner", "owner", "active", "2026-01-01", null);
    storage.sql.exec("INSERT INTO installed_extensions(extension_id,manifest_json,installed_by,installed_at,updated_at) VALUES(?,?,?,?,?)",
      "ext-legacy", JSON.stringify({ id: "ext-legacy", version: "old" }), "owner", "2026-01-01", "2026-01-01");
    storage.sql.exec("INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,instance_key,owner_key,installed_by,status,installed_at,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      "install-legacy", "ext-legacy", "tenant", "space", "project", null, "PROJECT_BOUND", "default", "owner", "owner", "active", "2026-01-01", null);

    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec("SELECT release_version FROM extension_instances WHERE instance_id='install-pinned'").toArray()).toEqual([{ release_version: "1.0.0" }]);
    expect(storage.sql.exec("SELECT release_version FROM extension_instances WHERE instance_id='install-legacy'").toArray()).toEqual([{ release_version: null }]);
    expect(storage.sql.exec("SELECT manifest_json FROM extension_installation_manifests WHERE instance_id='install-pinned'").toArray()).toEqual([{ manifest_json: pinnedManifest }]);
  });

  it("adds assistant and project-bound scopes without dropping older extension grants", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version < 79));
    storage.sql.exec("INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,owner_key,installed_by,status,installed_at,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "old-install", "ext-old", "tenant", "space", null, null, "SPACE_SHARED", "space:space", "owner", "active", "2026-01-01", null);
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec<{ scope: string }>("SELECT scope FROM extension_instances WHERE instance_id='old-install'").toArray()).toEqual([{ scope: "SPACE_SHARED" }]);
    storage.sql.exec("INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,owner_key,installed_by,status,installed_at,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "assistant-install", "ext-assistant", "tenant", "space", null, null, "SPACE_ASSISTANT", "space:space:assistant", "owner", "active", "2026-01-01", null);
    expect(storage.sql.exec<{ scope: string }>("SELECT scope FROM extension_instances WHERE instance_id='assistant-install'").toArray()).toEqual([{ scope: "SPACE_ASSISTANT" }]);
    storage.sql.exec("INSERT INTO extension_instances(instance_id,extension_id,tenant_id,space_id,project_id,user_id,scope,owner_key,installed_by,status,installed_at,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      "project-bound-install", "ext-project-bound", "tenant", "space", "project-a", null, "PROJECT_BOUND", "space:space:project:project-a:bound", "owner", "active", "2026-01-01", null);
    expect(storage.sql.exec<{ scope: string }>("SELECT scope FROM extension_instances WHERE instance_id='project-bound-install'").toArray()).toEqual([{ scope: "PROJECT_BOUND" }]);
  });

  it("creates project, Foundry and Space glossary tables and replays every migration exactly once", () => {
    const storage = createDOStorage();
    applyMigrations(
      storage as unknown as {
        sql: SqlStorage;
        transactionSync<T>(closure: () => T): T;
      },
      SPACE_DO_MIGRATIONS
    );
    applyMigrations(
      storage as unknown as {
        sql: SqlStorage;
        transactionSync<T>(closure: () => T): T;
      },
      SPACE_DO_MIGRATIONS
    );
    const table = storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='project_demo_fixtures'"
      )
      .toArray();
    const foundryTemplateTable = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='foundry_templates'").toArray();
    const foundryRequestTable = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='foundry_feature_requests'").toArray();
    const acceptedWorkerTable = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='accepted_cross_space_workers'").toArray();
    const glossaryTable = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_glossary_terms'").toArray();
    const coordinationTable = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_coordination_entries'").toArray();
    const singletonCoordinationTables = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('space_coordination_singleton_policies','space_coordination_singleton_policy_events','space_coordination_singleton_reservations')").toArray();
    const blackboardProjectIndex = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_projects_space_id'").toArray();
    const foundrySchema = storage.sql.exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='foundry_templates'").toArray()[0]?.sql;
    const applied = storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM _migrations WHERE version = 67"
      )
      .toArray();
    const acceptedWorkerMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 69").toArray();
    const glossaryMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 70").toArray();
    const singletonCoordinationMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 134").toArray();
    const customerVoiceColumns = storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('voice_call_sessions')").toArray().map((column) => column.name);
    const customerVoiceMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 71").toArray();
    const customModelLifecycle = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='custom_model_lifecycle'").toArray();
    const customModelLifecycleMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 72").toArray();
    const retentionMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 73").toArray();
    const retentionHoldMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 74").toArray();
    const spendReservationMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 75").toArray();
    const testSetMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 76").toArray();
    const archiveResumeMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 77").toArray();
    const archiveRewrapMigration = storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM _migrations WHERE version = 78").toArray();
    const spendReservationTables = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('project_spend_reservations','project_spend_run_settlements')").toArray();
    const sessionColumns = storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('sessions')").toArray().map(column => column.name);
    const retentionTables = storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('space_retention_policies','space_retention_previews','space_archive_records','space_archive_restore_previews')").toArray();
    const archiveRestoreColumns = storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_archive_restores')").toArray().map(column => column.name);
    expect(table).toHaveLength(1);
    expect(foundryTemplateTable).toHaveLength(1);
    expect(foundryRequestTable).toHaveLength(1);
    expect(acceptedWorkerTable).toHaveLength(1);
    expect(glossaryTable).toHaveLength(1);
    expect(coordinationTable).toHaveLength(1);
    expect(singletonCoordinationTables).toHaveLength(3);
    expect(blackboardProjectIndex).toHaveLength(1);
    expect(foundrySchema).toContain("validated_version");
    expect(applied[0]?.count).toBe(1);
    expect(acceptedWorkerMigration[0]?.count).toBe(1);
    expect(glossaryMigration[0]?.count).toBe(1);
    expect(singletonCoordinationMigration[0]?.count).toBe(1);
    expect(customerVoiceMigration[0]?.count).toBe(1);
    expect(customModelLifecycle).toHaveLength(1);
    expect(customModelLifecycleMigration[0]?.count).toBe(1);
    expect(retentionMigration[0]?.count).toBe(1);
    expect(retentionHoldMigration[0]?.count).toBe(1);
    expect(spendReservationMigration[0]?.count).toBe(1);
    expect(archiveResumeMigration[0]?.count).toBe(1);
    expect(archiveRewrapMigration[0]?.count).toBe(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_archive_rewrap_jobs'").toArray()).toHaveLength(1);
    expect(testSetMigration[0]?.count).toBe(1);
    expect(spendReservationTables).toHaveLength(2);
    expect(sessionColumns).toContain("retention_hold");
    expect(retentionTables).toHaveLength(4);
    expect(archiveRestoreColumns).toContain("skipped_counts_json");
    expect(customerVoiceColumns).toContain("customer_agent_id");
    expect(customerVoiceColumns).toContain("number_binding_id");
    storage.sql.exec(
      "INSERT INTO project_demo_fixtures (project_id, fixture_id, fixture_kind, data_json) VALUES (?, ?, ?, ?)",
      "project-1",
      "sample-1",
      "nda_clause",
      JSON.stringify({ synthetic: true })
    );
    expect(
      storage.sql
        .exec<{ fixture_kind: string; data_json: string }>(
          "SELECT fixture_kind, data_json FROM project_demo_fixtures WHERE project_id = ? AND fixture_id = ?",
          "project-1",
          "sample-1"
        )
        .toArray()[0]
    ).toMatchObject({
      fixture_kind: "nda_clause",
      data_json: '{"synthetic":true}',
    });
    storage.sql.exec("INSERT INTO space_glossary_terms (space_id, term_norm, term, locale, meaning, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      "space-a", "moyo", "Moyo", "sn", "community health worker", "owner-a", "now", "now");
    expect(() => storage.sql.exec("INSERT INTO space_glossary_terms (space_id, term_norm, term, locale, meaning, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      "space-a", "moyo", "Moyo", "sn", "duplicate", "owner-a", "now", "now")).toThrow();
    storage.sql.exec("INSERT INTO space_glossary_terms (space_id, term_norm, term, locale, meaning, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      "space-b", "moyo", "Moyo", "sn", "isolated term", "owner-b", "now", "now");
    expect(storage.sql.exec<{ meaning: string }>("SELECT meaning FROM space_glossary_terms WHERE space_id = ? AND term_norm = ?", "space-b", "moyo").toArray()[0]?.meaning).toBe("isolated term");
  });

  it("preserves an existing private adapter as explicitly unverified legacy state", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter((migration) => migration.version < 72));
    storage.sql.exec("INSERT INTO custom_model_manifests (model_id,space_id,base_model,lora_adapter_id) VALUES (?,?,?,?)",
      "custom/legacy", "space-legacy", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "adapter/legacy");
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec<{ status: string; provider_evidence: string; consent_facts_json: string }>(
      "SELECT status,provider_evidence,consent_facts_json FROM custom_model_lifecycle WHERE space_id=? AND model_id=?", "space-legacy", "custom/legacy",
    ).toArray()[0]).toMatchObject({ status: "active", provider_evidence: "legacy_unverified", consent_facts_json: '{"legacy_unverified":true}' });
  });

  it("adds verification fields and upgrades legacy reservation tables for uncertain decision holds", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version < 106));
    storage.sql.exec("INSERT INTO spaces(id,name,space_type,created_at) VALUES(?,?,?,?)", "s-1", "Space", "team", "2026-10-31");
    storage.sql.exec("INSERT INTO tasks(id,space_id,title) VALUES(?,?,?)", "task-legacy", "s-1", "legacy task");
    storage.sql.exec("INSERT INTO project_spend_reservations(reservation_id,project_id,run_id,day,credits,status,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,'held',?,?,?)", "legacy-r", "p-1", "run-1", "2026-10-31", 5, "2099-01-01", "now", "now");
    const taskColumnsBefore = storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('tasks')").toArray().map(row => row.name);
    expect(taskColumnsBefore).not.toContain("verification_status");
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS);
    const taskColumnsAfter = storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('tasks')").toArray().map(row => row.name);
    expect(taskColumnsAfter).toContain("verification_status");
    expect(taskColumnsAfter).toContain("verification_reason");
    expect(storage.sql.exec<{ verification_status: string | null }>("SELECT verification_status FROM tasks WHERE id='task-legacy'").toArray()).toEqual([{ verification_status: null }]);
    const reservationSql = storage.sql.exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='project_spend_reservations'").toArray()[0]?.sql ?? "";
    expect(reservationSql).toContain("'uncertain'");
    expect(storage.sql.exec<{status:string;credits:number}>("SELECT status,credits FROM project_spend_reservations WHERE reservation_id='legacy-r'").toArray()).toEqual([{status:"held",credits:5}]);
    storage.sql.exec("UPDATE project_spend_reservations SET status='uncertain' WHERE reservation_id='legacy-r'");
    expect(storage.sql.exec<{status:string}>("SELECT status FROM project_spend_reservations WHERE reservation_id='legacy-r'").toArray()).toEqual([{status:"uncertain"}]);
    storage.sql.exec("INSERT INTO project_decision_uncertainties(reservation_id,project_id,marked_at) VALUES(?,?,?)", "r-1", "p-1", "2026-10-31");
    expect(storage.sql.exec("SELECT reservation_id FROM project_decision_uncertainties WHERE project_id='p-1'").toArray()).toEqual([{ reservation_id: "r-1" }]);
  });

  it("binds member-created bots without an agent to the default planner and leaves other projects alone", async () => {
    const space = await import("./SpaceDO");
    const storage = createDOStorage();
    const runner = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(runner, space.SPACE_DO_MIGRATIONS.filter((migration) => migration.version < 182));
    const insert = (id: string, createdBy: string | null, agent: string | null, kind: string, role: string | null, allowed: string | null) =>
      storage.sql.exec(`INSERT INTO projects (id,space_id,name,description,status,kind,default_agent_id,created_by,role,allowed_agent_ids,created_at)
        VALUES (?,?,?,?,'active',?,?,?,?,?,'2026-12-01')`, id, "s1", id, "", kind, agent, createdBy, role, allowed);
    insert("hired", "u1", null, "DualPane", null, null);
    insert("custom", "u1", "agent-x", "DualPane", null, null);
    insert("template-data", null, null, "DualPane", null, null);
    insert("restricted", "u1", null, "DualPane", null, JSON.stringify(["agent-y"]));
    insert("space-bot", null, "naelao-agent", "DualPane", "space", null);
    applyMigrations(runner, space.SPACE_DO_MIGRATIONS);
    const agents = Object.fromEntries(storage.sql.exec<{ id: string; default_agent_id: string | null }>("SELECT id,default_agent_id FROM projects ORDER BY id").toArray().map((row) => [row.id, row.default_agent_id]));
    expect(agents).toEqual({ custom: "agent-x", hired: "naelao-agent", restricted: null, "space-bot": "naelao-agent", "template-data": null });
  });

  it("loads the SpaceDO migration runner without generated package aliases", async () => {
    const space = await import("./SpaceDO");
    expect(space.SPACE_DO_MIGRATIONS.at(-1)?.version).toBe(188);
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, space.SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('event_triggers')").toArray().map(column => column.name)).toContain("updated_by");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('threads')").toArray().map(column => column.name)).toContain("group_project_ids");
    for (const table of ["assistant_policy", "agent_policy_overrides"])
      expect(storage.sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`).toArray().map(column => column.name)).toContain("ask_before_actions");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_archive_restores')").toArray().map(column => column.name)).toContain("safety_actions_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_template_setup_drafts')").toArray().map(column => column.name)).toContain("setup_values_ciphertext");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_blueprint_installations')").toArray().map(column => column.name)).toContain("extension_requirements_review_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_blueprint_installations')").toArray().map(column => column.name)).toContain("listing_id");
    for (const table of ["bot_group_board_tasks", "bot_group_board_events", "bot_group_board_votes", "bot_group_extension_installations"])
      expect(storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`).toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='bot_legacy_share_conversions'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='bot_legacy_share_issues'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='bot_legacy_share_quarantine_members'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('bot_legacy_share_issues')").toArray().map(column => column.name))
      .not.toContain("message_content");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('bot_guest_model_policies')").toArray().map(column => column.name)).toContain("fallback_model_id");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('extension_resource_objects')").toArray().map(column => column.name)).toContain("content_base64");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_shared_extension_update_receipts')").toArray().map(column => column.name))
      .toContain("authority_expansion_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('project_extension_update_receipts')").toArray().map(column => column.name))
      .toContain("source_generation");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('subspace_blackboard_broadcasts')").toArray().map(column => column.name))
      .toContain("route_ids_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_shared_extension_update_receipts')").toArray().map(column => column.name))
      .toContain("schema_migrations_retained_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_shared_extension_update_receipts')").toArray().map(column => column.name))
      .toContain("dependency_expansion_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_shared_extension_update_receipts')").toArray().map(column => column.name))
      .toContain("dependency_closure_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_blueprint_installations')").toArray().map(column => column.name)).toContain("setup_schema_version");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_template_setup_update_events'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_runtime_work_leases'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_settings_audit_events'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_installation_settings_drafts'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_installation_settings_versions'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_resource_grants'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_resource_grant_events'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_resource_operation_leases'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='product_user_micro_app_uninstalls'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('extension_settings_audit_events')").toArray().map(column => column.name)).toContain("target");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('extension_project_knowledge_policies','extension_project_knowledge_grants','extension_project_knowledge_events')").toArray()).toHaveLength(3);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('extension_project_knowledge_grants')").toArray().map(column => column.name)).toContain("publication_revision");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('extension_project_knowledge_events')").toArray().map(column => column.name)).toContain("publication_revisions_json");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_shared_extension_update_receipts'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_publisher_revocation_receipts'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_coordination_audit_events'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_coordination_policies'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_coordination_policy_events'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='space_coordination_use_requests'").toArray()).toHaveLength(1);
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_coordination_entries')").toArray().map(column => column.name)).toContain("schema_version");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_coordination_entries')").toArray().map(column => column.name)).toContain("last_confirmed_at");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('space_coordination_entries')").toArray().map(column => column.name)).toContain("expires_at");
    expect(storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('bot_group_memberships')").toArray().map(column => column.name))
      .toEqual(expect.arrayContaining(["group_thread_id", "member_bot_id", "bot_owner_user_id", "role", "status", "requested_preset", "accepted_preset", "invited_by", "accepted_at", "removed_at"]));
  });

  it("seeds the compatibility task board for groups created before group-scoped installs", () => {
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version < 180));
    storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by,default_agent_id,status) VALUES(?,?,?,?,?,'active')",
      "host-bot", "space-a", "Host bot", "owner-a", "agent-a");
    storage.sql.exec("INSERT INTO threads(id,space_id,user_id,project_id,status) VALUES(?,?,?,?, 'active')",
      "group-a", "space-a", "owner-a", "host-bot");
    storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,invited_by,accepted_at,created_at,updated_at)
      VALUES(?,?,?,?,?,'host','accepted',NULL,?,?,?)`,
    "membership-a", "group-a", "space-a", "host-bot", "owner-a", "2026-12-04", "2026-12-04", "2026-12-04");
    applyMigrations(migrationStorage, SPACE_DO_MIGRATIONS.filter(migration => migration.version === 180));
    expect(storage.sql.exec<{ extension_id: string; status: string }>(
      "SELECT extension_id,status FROM bot_group_extension_installations WHERE group_thread_id='group-a'").toArray())
      .toEqual([{ extension_id: "ext_group_task_board", status: "active" }]);
  });

  it("adds an append-preserving group invitation record with access and lifecycle constraints", async () => {
    const space = await import("./SpaceDO");
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, space.SPACE_DO_MIGRATIONS);

    storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,invited_by,created_at,updated_at)
      VALUES ('host','thread','space','host-bot','host-user','host','accepted',NULL,'t0','t0')`);
    storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,invited_by,created_at,updated_at)
      VALUES ('invite','thread','space','guest-bot','guest-user','guest','pending','read_only','host-user','t1','t1')`);
    expect(storage.sql.exec<{ status: string; accepted_preset: string | null }>(
      "SELECT status,accepted_preset FROM bot_group_memberships WHERE id='invite'").toArray())
      .toEqual([{ status: "pending", accepted_preset: null }]);

    expect(() => storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,invited_by,created_at,updated_at)
      VALUES ('duplicate','thread','space','guest-bot','guest-user','guest','pending','read_only','host-user','t2','t2')`)).toThrow();
    expect(() => storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,requested_target,invited_by,created_at,updated_at)
      VALUES ('bad-target','thread','space','other-bot','other-user','guest','pending','edit_named_target',NULL,'host-user','t2','t2')`)).toThrow();
    expect(() => storage.sql.exec(`INSERT INTO bot_group_memberships
      (id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,invited_by,created_at,updated_at)
      VALUES ('bad-accept','thread','space','other-bot','other-user','guest','accepted','read_only','host-user','t2','t2')`)).toThrow();
  });

  it("backfills the active phone settings revision before pinned calls use it", async () => {
    const space = await import("./SpaceDO");
    const storage = createDOStorage();
    const beforePinHistory = space.SPACE_DO_MIGRATIONS.filter(migration => migration.version <= 142);
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, beforePinHistory);
    storage.sql.exec("INSERT INTO extension_installation_settings(instance_id,settings_json,revision,updated_at,schema_version) VALUES(?,?,?,?,?)",
      "legacy-install", JSON.stringify({ greeting: "Legacy published" }), 4, "2026-11-14T00:00:00.000Z", 1);
    const pinHistory = space.SPACE_DO_MIGRATIONS.filter(migration => migration.version === 143);
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, pinHistory);
    expect(storage.sql.exec("SELECT instance_id,version,settings_json,published_by FROM extension_installation_settings_versions WHERE instance_id='legacy-install'").toArray())
      .toEqual([{ instance_id: "legacy-install", version: 4, settings_json: JSON.stringify({ greeting: "Legacy published" }), published_by: "migration-backfill" }]);
  });

  it("migrates existing coordination facts as schema v1 with their member audience intact", async () => {
    const space = await import("./SpaceDO");
    const storage = createDOStorage();
    const migrationStorage = storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T };
    applyMigrations(migrationStorage, space.SPACE_DO_MIGRATIONS.filter(migration => migration.version < 119));
    storage.sql.exec(`INSERT INTO space_coordination_entries
      (tenant_id,space_id,entry_id,capability_key,label,description,audience,status,advisory_only,version,provenance,created_by,approved_by,approved_role,created_at,updated_at)
      VALUES ('tenant','space','legacy','official.website','Company site','Approved fact','space_members','active',1,1,'explicit_owner_or_admin_approval','owner','owner','owner','2026-11-12T00:00:00.000Z','2026-11-12T00:00:00.000Z')`);
    applyMigrations(migrationStorage, space.SPACE_DO_MIGRATIONS);
    expect(storage.sql.exec<{ schema_version: number; audience: string; label: string; last_confirmed_at: string; last_confirmed_by: string }>(
      "SELECT schema_version,audience,label,last_confirmed_at,last_confirmed_by FROM space_coordination_entries WHERE entry_id='legacy'").toArray())
      .toEqual([{ schema_version: 1, audience: "space_members", label: "Company site", last_confirmed_at: "2026-11-12T00:00:00.000Z", last_confirmed_by: "owner" }]);
  });
});
