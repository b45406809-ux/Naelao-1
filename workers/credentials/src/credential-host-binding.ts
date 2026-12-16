/**
 * Per-credential allowed hosts (spec D11.M7.1, D11.8.3). A bearer secret may only be attached to
 * requests whose hostname is on its owner's list. Pure functions; the egress route calls them.
 */

export const MAX_CREDENTIAL_ALLOWED_HOSTS = 20;

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type AllowedHostsResult = { ok: true; hosts: string[] } | { ok: false; reason: string };

/** Exact DNS names only: no scheme, path, port, wildcard, IP literal or single-label host. */
export function normalizeAllowedHosts(input: unknown): AllowedHostsResult {
  if (!Array.isArray(input)) return { ok: false, reason: "allowed_hosts must be an array" };
  if (input.length === 0 || input.length > MAX_CREDENTIAL_ALLOWED_HOSTS) {
    return { ok: false, reason: `allowed_hosts must list 1 to ${MAX_CREDENTIAL_ALLOWED_HOSTS} hosts` };
  }
  const hosts = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") return { ok: false, reason: "allowed_hosts entries must be strings" };
    const host = raw.trim().toLowerCase().replace(/\.$/, "");
    if (host.length === 0 || host.length > 253) return { ok: false, reason: "allowed host is empty or too long" };
    const labels = host.split(".");
    if (labels.length < 2 || labels.some((label) => !DNS_LABEL.test(label))) {
      return { ok: false, reason: "allowed hosts must be exact DNS names (no wildcards, IPs, ports or paths)" };
    }
    if (labels[labels.length - 1]!.match(/^\d+$/)) return { ok: false, reason: "IP literals are not allowed" };
    hosts.add(host);
  }
  return { ok: true, hosts: [...hosts] };
}

/**
 * Null/undefined means the row predates the column: unrestricted, as before the migration.
 * A present but unreadable value fails closed to an empty list.
 */
export function parseAllowedHostsJson(value: string | null | undefined): string[] | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    const result = normalizeAllowedHosts(parsed);
    return result.ok ? result.hosts : [];
  } catch {
    return [];
  }
}

export function credentialHostAllowed(allowed: string[] | null, url: URL): boolean {
  if (allowed === null) return true;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return allowed.includes(host);
}
