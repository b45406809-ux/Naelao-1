/** What a one-off worker may run: the operations the planner named, and the ones they cannot work without. */

const COMPANIONS: Record<string, string[]> = {
  "mcp.call": ["mcp.list_servers", "mcp.list_tools"],
  "mcp.list_tools": ["mcp.list_servers"],
  "environment.execute": ["environment.list", "environment.status"],
  "environment.status": ["environment.list"],
  "environment.screen": ["environment.list"],
  "environment.screen_input": ["environment.list", "environment.screen"],
  "mail.draft": ["mail.identity"], "mail.send": ["mail.identity", "mail.draft"], "mail.inbox": ["mail.identity"], "mail.read": ["mail.identity", "mail.inbox"],
  "phone.draft": ["phone.status"], "phone.send": ["phone.status", "phone.draft"], "phone.inbox": ["phone.status"], "phone.read": ["phone.status", "phone.inbox"],
  "workflow.run": ["workflow.status"], "workflow.create": ["workflow.status"],
  search: ["fetch_page", "extract_content"],
};
const BROWSER_BASICS = ["browser.navigate", "browser.observe", "browser.screenshot", "browser.see", "browser.close"];
const ATTACHMENT_BASICS = ["attachment.list", "attachment.inspect"];
/** Reading the workspace, and with it long saved results, stays with every worker. */
const ALWAYS = ["Read", "Glob", "Grep"];

export function workerOperations(requested: readonly string[]): string[] {
  const allowed = new Set<string>(ALWAYS);
  for (const name of requested) {
    allowed.add(name);
    for (const companion of COMPANIONS[name] ?? []) allowed.add(companion);
    for (const companion of name.startsWith("browser.") ? BROWSER_BASICS : name.startsWith("attachment.") ? ATTACHMENT_BASICS : []) allowed.add(companion);
  }
  // The connector's operations also answer to their bare names.
  for (const name of [...allowed]) if (name.startsWith("mcp.")) allowed.add(name.slice(4));
  return [...allowed].sort();
}

/** Whether a narrowed worker keeps an operation of one of its tool groups. The shell and its interpreters stay
 *  whole (named operations run through it), and naming a group keeps all of it. */
export function workerKeeps(group: string, operation: string, allowed: ReadonlySet<string>): boolean {
  return group === "code-exec" || allowed.has(group) || allowed.has(operation);
}
