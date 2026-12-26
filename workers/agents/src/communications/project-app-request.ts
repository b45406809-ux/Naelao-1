/** P24.09c: one request against a Project's connected accounts, run through the MCP hub (which meters it and
 *  screens what leaves). The accounts are the ones the Project has at this moment. */
export type ProjectAppRequest =
  | { op: "list" }
  | { op: "tools"; app: string; search?: string }
  | { op: "call"; app: string; tool: string; arguments: Record<string, unknown> };
export type ProjectAppConnection = { app: string; connection_id: string };

export async function projectAppRequest(
  connections: ProjectAppConnection[],
  hub: (path: string, init: { method: "GET" | "POST"; body?: unknown }) => Promise<Response>,
  request: ProjectAppRequest,
): Promise<unknown> {
  if (request.op === "list") return { apps: connections.map((connection) => connection.app) };
  const connection = connections.find((item) => item.app === request.app.toLowerCase());
  if (!connection) throw new Error(`'${request.app}' is not connected for this Project. Its owner or an admin can connect it on the Project page.`);
  if (request.op === "tools") {
    const response = await hub(`/connectors/composio/tools?connection_id=${encodeURIComponent(connection.connection_id)}`, { method: "GET" });
    const body = await response.json().catch(() => ({})) as { tools?: Array<{ slug?: string; description?: string; input_parameters?: { properties?: Record<string, unknown>; required?: string[] } }> };
    if (!response.ok) throw new Error("project_app_tools_unavailable");
    const wanted = request.search?.toLowerCase();
    return { tools: (body.tools ?? [])
      .filter((tool) => tool.slug && (!wanted || `${tool.slug} ${tool.description ?? ""}`.toLowerCase().includes(wanted)))
      .slice(0, 40)
      .map((tool) => ({ tool: tool.slug, does: (tool.description ?? "").slice(0, 160),
        arguments: Object.keys(tool.input_parameters?.properties ?? {}), required: tool.input_parameters?.required ?? [] })) };
  }
  // A Composio tool is named after its app, so one app's account is never asked to run another's action.
  if (!request.tool.toUpperCase().startsWith(`${connection.app.toUpperCase().replace(/-/g, "_")}_`)) throw new Error(`'${request.tool}' is not a ${connection.app} action`);
  const response = await hub("/connectors/composio/execute", { method: "POST", body: { connection_id: connection.connection_id, action: request.tool, arguments: request.arguments } });
  const body = await response.json().catch(() => ({})) as { result?: unknown; message?: string; error_code?: string };
  if (!response.ok) throw new Error(body.message ?? body.error_code ?? "project_app_call_failed");
  return { result: body.result };
}
