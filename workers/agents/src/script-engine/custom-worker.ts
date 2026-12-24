/** The tool groups of a worker assembled from named operations. It runs those operations through Bash, so naming
 *  any of them brings the shell. */
export function customWorkerPrebuilts(configured: readonly string[], requested: ReadonlySet<string>,
  operationsOf: (name: string) => Record<string, unknown> | undefined): string[] {
  const files = ["Read", "Write", "Edit"].some((tool) => requested.has(tool));
  const shell = requested.has("Bash") || [...requested].some((tool) => tool.includes("."));
  return configured.filter((name) => {
    const operations = operationsOf(name);
    if (!operations) return false;
    if (requested.has(name) || Object.keys(operations).some((operation) => requested.has(operation))) return true;
    if (files && ["file-manager", "r2-workspace", "workspace", "artifacts"].includes(name)) return true;
    return shell && name === "code-exec";
  });
}
