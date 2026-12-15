// One computer per Space, one account per project bot.
//
// By default every project in a Space uses the Space's one shared Agent37 computer, the way people in a
// family share one PC: each project bot signs in to its own Linux account with its own home folder and no
// admin rights, so one bot cannot read another bot's files. Secrets are handed to a single command and are
// never written to the computer. The Space's plan caps how many accounts can be busy at once and how big the
// computer may be; a project on a plan that allows it can have a computer of its own instead.
//
// Settings live in the Space's config_json at productConfig.computer (Space settings or the template builder):
//   { profile: "standard-2", accounts: 3, dedicatedProjects: ["proj_a"] }

export type ComputerProfile = "lite" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
const PROFILES: readonly ComputerProfile[] = ["lite", "standard-1", "standard-2", "standard-3", "standard-4"];

export interface SpaceComputerSettings {
  /** Size of the shared computer. */
  profile: ComputerProfile;
  /** Project bot accounts that can run commands at the same time. Already checked against the plan when saved. */
  accounts: number;
  /** Projects that use a computer of their own instead of an account on the shared one. */
  dedicatedProjects: string[];
}

export const DEFAULT_SPACE_COMPUTER: Readonly<SpaceComputerSettings> = Object.freeze({ profile: "standard-1", accounts: 1, dedicatedProjects: [] });
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const MAX_ACCOUNTS = 64;
const MAX_DEDICATED = 500;

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Reads productConfig.computer from a Space config (object or JSON text). Bad or missing values fall back to defaults. */
export function readSpaceComputerSettings(config: unknown): SpaceComputerSettings {
  let parsed: unknown = config;
  if (typeof config === "string") { try { parsed = JSON.parse(config); } catch { parsed = {}; } }
  const raw = obj(obj(obj(parsed).productConfig).computer);
  const profile = PROFILES.includes(raw.profile as ComputerProfile) ? raw.profile as ComputerProfile : DEFAULT_SPACE_COMPUTER.profile;
  const accounts = typeof raw.accounts === "number" && Number.isInteger(raw.accounts) && raw.accounts >= 1
    ? Math.min(raw.accounts, MAX_ACCOUNTS) : DEFAULT_SPACE_COMPUTER.accounts;
  const dedicatedProjects = Array.isArray(raw.dedicatedProjects)
    ? [...new Set(raw.dedicatedProjects.filter((id): id is string => typeof id === "string" && PROJECT_ID.test(id)))].slice(0, MAX_DEDICATED)
    : [];
  return { profile, accounts, dedicatedProjects };
}

/** Whether a project uses the Space's shared computer (as its own account) or a computer of its own. */
export function computerPlacement(settings: SpaceComputerSettings, projectId: string): "shared" | "dedicated" {
  return settings.dedicatedProjects.includes(projectId) ? "dedicated" : "shared";
}

/** The Linux account a project bot uses on the shared computer: stable, lowercase, at most 15 characters. */
export async function projectAccountName(tenantId: string, spaceId: string, projectId: string): Promise<string> {
  const web = globalThis as unknown as { crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } }; TextEncoder: new () => { encode(text: string): Uint8Array } };
  const bytes = await web.crypto.subtle.digest("SHA-256", new web.TextEncoder().encode(JSON.stringify([tenantId, spaceId, projectId])));
  return `nb_${[...new Uint8Array(bytes)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function accountHome(account: string): string {
  return `/home/${account}`;
}

/**
 * Where a shared-computer command runs. Relative paths are resolved inside the account's home folder;
 * absolute paths must stay inside it. Throws `shared_computer_cwd_outside_home` otherwise.
 */
export function accountWorkingDirectory(account: string, cwd?: string): string {
  const home = accountHome(account);
  if (cwd === undefined || cwd === "" || cwd === "~") return home;
  const path = cwd.startsWith("/") ? cwd : cwd.startsWith("~/") ? `${home}/${cwd.slice(2)}` : `${home}/${cwd}`;
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") { parts.pop(); continue; }
    parts.push(segment);
  }
  const resolved = `/${parts.join("/")}`;
  if (resolved !== home && !resolved.startsWith(`${home}/`)) throw new Error("shared_computer_cwd_outside_home");
  return resolved;
}

/**
 * The shell program that runs one command as a project's account. It creates the account on first use
 * (own home folder, mode 700, no sudo rights), then runs the command as that account with HOME set, only the
 * named environment variables passed through, and the working directory inside the home folder.
 * Positional parameters: $1 account, $2 working directory, $3 comma-separated variable names, then the command.
 */
export const RUN_AS_ACCOUNT_SCRIPT = [
  "set -eu",
  'acct="$1"; dir="$2"; keep="$3"; shift 3',
  'if [ "$(id -u)" = 0 ]; then as_root=""; else as_root="sudo -n"; fi',
  'if ! id -u "$acct" >/dev/null 2>&1; then',
  '  $as_root useradd --create-home --shell /bin/bash --user-group "$acct"',
  '  $as_root chmod 700 "/home/$acct"',
  "fi",
  'if [ -n "$keep" ]; then pass="--preserve-env=$keep"; else pass=""; fi',
  'exec sudo -n -H -u "$acct" $pass -- sh -c \'mkdir -p "$1" && cd "$1" && shift && exec "$@"\' naelao-run "$dir" "$@"',
].join("\n");

export interface AccountCommand {
  command: string;
  args: string[];
  /** The caller passes these to the provider as the command's environment; they are never written to disk. */
  environment: Record<string, string>;
  account: string;
  cwd: string;
}

/** Rewrites one command so it runs as the project's own account on the shared computer. */
export function commandAsAccount(input: { account: string; command: string; args?: readonly string[]; cwd?: string; environment?: Record<string, string> }): AccountCommand {
  if (!/^nb_[a-f0-9]{12}$/.test(input.account)) throw new Error("shared_computer_account_invalid");
  const cwd = accountWorkingDirectory(input.account, input.cwd);
  const environment = { ...(input.environment ?? {}) };
  for (const name of Object.keys(environment)) if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new Error("invalid_execution_environment");
  return {
    command: "sh",
    args: ["-c", RUN_AS_ACCOUNT_SCRIPT, "naelao-account", input.account, cwd, Object.keys(environment).join(","), input.command, ...(input.args ?? [])],
    environment,
    account: input.account,
    cwd,
  };
}

/**
 * Admission for the shared computer: an account that is already busy may run more commands; a new account is
 * admitted only while fewer than `limit` accounts are busy.
 */
export function admitSharedAccount(input: { limit: number; busyAccounts: readonly string[]; account: string }):
  { ok: true } | { ok: false; busy: number; limit: number } {
  const busy = new Set(input.busyAccounts);
  const limit = Math.max(1, Math.floor(input.limit));
  if (busy.has(input.account) || busy.size < limit) return { ok: true };
  return { ok: false, busy: busy.size, limit };
}
