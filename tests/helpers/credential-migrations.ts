import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Shared fixture helper: the infra/migrations files that define or alter `space_credentials`,
// applied in numeric order. Unit tests that run the credentials worker (or the vault boundary)
// against an in-memory SQLite database must load ALL of them, not a hand-picked subset: the
// worker SELECTs and INSERTs columns added by later migrations (e.g. 0351 adds
// `allowed_hosts_json`), so a stale subset fails with "no column named ...".
//
// Drift guard: `assertCredentialMigrationsComplete()` scans infra/migrations for every file whose
// non-comment SQL touches `space_credentials` and throws if the list below is missing one. Add the
// new migration name here when a future migration alters the table; the guard fails loudly otherwise.

const MIGRATIONS_DIR = join(__dirname, "../../infra/migrations");

export const CREDENTIAL_MIGRATION_FILES = [
  "0040_space_credentials.sql",
  "0069_credential_sharing_and_product_tier.sql",
  "0082_project_bound_credentials.sql",
  "0351_credential_allowed_hosts.sql",
] as const;

const TOUCHES_SPACE_CREDENTIALS = /\b(ALTER\s+TABLE|CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)|DROP\s+TABLE|REFERENCES|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+[^;]*\bspace_credentials\b/i;

// Strips `--` line comments (full-line and trailing), so a comment that merely names the table
// (e.g. `-- vault pointer (space_credentials.name)`) is not mistaken for a statement on it.
function sqlWithoutComments(sql: string): string {
  return sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n");
}

/** Throws if a migration that alters space_credentials is missing from CREDENTIAL_MIGRATION_FILES. */
export function assertCredentialMigrationsComplete(): void {
  const listed = new Set<string>(CREDENTIAL_MIGRATION_FILES);
  const missing = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .filter((file) => !listed.has(file))
    .filter((file) => TOUCHES_SPACE_CREDENTIALS.test(sqlWithoutComments(readFileSync(join(MIGRATIONS_DIR, file), "utf8"))));
  if (missing.length > 0) {
    throw new Error(`tests/helpers/credential-migrations.ts is missing migration(s) that alter space_credentials: ${missing.join(", ")}`);
  }
}

/** The credential-table migrations as SQL strings, in apply order. */
export function credentialMigrationSql(): string[] {
  assertCredentialMigrationsComplete();
  return CREDENTIAL_MIGRATION_FILES.map((file) => readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
}
