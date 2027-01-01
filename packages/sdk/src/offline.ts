import type { ExtensionManifest, ExtensionWorkflowContext } from "@naelao/agent-sdk";

type Row = Record<string, unknown>;
export interface OfflineWorkflowInput {
  manifest: ExtensionManifest;
  workflowId: string;
  /** Your workflow file's exported `execute`. */
  execute: (step: OfflineStep, ctx: ExtensionWorkflowContext<any>) => unknown;
  params?: Record<string, unknown>;
  /** Starting rows, keyed by gadget id then table. Each row needs an `id` for get, update and delete. */
  tables?: Readonly<Record<string, Readonly<Record<string, readonly Row[]>>>>;
  /** One stand-in per tool your workflow calls. What it returns becomes `output` of the tool's result. */
  tools?: Readonly<Record<string, (params: Record<string, unknown>) => unknown>>;
  /** Payloads for `step.waitForEvent`, keyed by the wait's name. */
  events?: Readonly<Record<string, unknown>>;
}
export interface OfflineStep {
  do<T>(name: string, run: () => T | Promise<T>): Promise<T>;
  do<T>(name: string, options: unknown, run: () => T | Promise<T>): Promise<T>;
  sleep(name: string, duration: string | number): Promise<void>;
  sleepUntil(name: string, date: Date | number): Promise<void>;
  waitForEvent(name: string, options?: unknown): Promise<unknown>;
}

const copy = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;

/** Runs one workflow in this process with in-memory tables and your own stand-ins for tools. It enforces the
 * manifest's `toolNames` and `gadgetActions` grants. Nothing reaches Naelao, a provider or a model, so it proves
 * your logic, not plan limits, approvals or the real tools' answers. */
export async function runWorkflowOffline(input: OfflineWorkflowInput) {
  const bundle = input.manifest.bundle;
  const workflow = bundle?.primitives.find(part => part.kind === "workflow" && part.id === input.workflowId);
  if (!bundle || workflow?.kind !== "workflow") throw new Error("workflow_not_in_manifest");
  const role = bundle.workerRoles?.find(item => item.entry === workflow.entry && item.primitiveIds.includes(workflow.id));
  const tables = copy(input.tables ?? {}) as Record<string, Record<string, Row[]>>;
  const calls: Array<{ key: string; operation: string; params: Record<string, unknown> }> = [];
  const sleeps: Array<{ name: string; for: string | number }> = [];
  const done = new Map<string, unknown>(), effects = new Map<string, unknown>();

  /** Like the host: a step key belongs to one call, and asking again returns the first answer. */
  const effect = async (key: string, operation: string, params: Record<string, unknown>, run: () => unknown): Promise<any> => {
    if (!workflow.toolNames.includes(operation)) throw new Error(`workflow_capability_denied: add "${operation}" to toolNames`);
    const digest = JSON.stringify([operation, params]);
    const previous = effects.get(key) as { digest: string; result: unknown } | undefined;
    if (previous) {
      if (previous.digest !== digest) throw new Error(`workflow_step_key_reused: "${key}"`);
      return copy(previous.result);
    }
    calls.push({ key, operation, params: copy(params) });
    const result = copy(await run());
    effects.set(key, { digest, result });
    return copy(result);
  };

  const gadget = (key: string, action: "list" | "get" | "insert" | "update" | "delete", gadgetId: string, table: string,
    params: Record<string, unknown>, apply: (rows: Row[]) => unknown) => {
    const operation = `extension.gadget.${action}`;
    return effect(key, operation, { gadget_id: gadgetId, table, ...params }, () => {
      if (!role?.gadgetActions?.some(grant => grant.gadgetId === gadgetId && grant.operations.includes(operation) && grant.tables.includes(table)))
        throw new Error(`workflow_gadget_grant_missing: the worker role needs ${operation} on ${gadgetId}.${table}`);
      const data = apply(((tables[gadgetId] ??= {})[table] ??= []));
      // The host answers gadget calls with a JSON-RPC envelope, so read `result.structuredContent`.
      return { jsonrpc: "2.0", id: key, result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data } };
    });
  };
  const matches = (row: Row, filter: Row) => Object.entries(filter).every(([column, value]) => row[column] === value);

  const call = (key: string, operation: string, params: Record<string, unknown>) => effect(key, operation, params, async () => {
    const tool = input.tools?.[operation];
    if (!tool) throw new Error(`offline_tool_missing: pass tools["${operation}"]`);
    return { ok: true, output: await tool(copy(params)) };
  });

  const ctx = {
    params: copy(input.params ?? {}),
    tools: { call },
    search: { web: async (key: string, query: { query: string; limit?: number }) =>
      (await call(key, "search", { query: query.query, max_results: query.limit, snippets_only: true })).output },
    gadgets: {
      list: (key: string, id: string, table: string, options: { filter?: Row; limit?: number } = {}) =>
        gadget(key, "list", id, table, { ...options }, rows => rows.filter(row => matches(row, options.filter ?? {})).slice(0, options.limit ?? 100)),
      get: (key: string, id: string, table: string, rowId: unknown) =>
        gadget(key, "get", id, table, { id: rowId }, rows => rows.find(row => row.id === rowId) ?? null),
      insert: (key: string, id: string, table: string, record: Row) =>
        gadget(key, "insert", id, table, { record }, rows => { rows.push({ id: rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1, ...record }); return { inserted: true }; }),
      update: (key: string, id: string, table: string, rowId: unknown, record: Row) =>
        gadget(key, "update", id, table, { id: rowId, record }, rows => { const row = rows.find(item => item.id === rowId); if (row) Object.assign(row, record); return { updated: true }; }),
      delete: (key: string, id: string, table: string, rowId: unknown) =>
        gadget(key, "delete", id, table, { id: rowId }, rows => { const at = rows.findIndex(row => row.id === rowId); if (at >= 0) rows.splice(at, 1); return { deleted: true }; }),
    },
  } as unknown as ExtensionWorkflowContext<any>;

  const step: OfflineStep = {
    async do<T>(name: string, second: unknown, third?: () => T | Promise<T>): Promise<T> {
      const run = (typeof second === "function" ? second : third) as (() => T | Promise<T>) | undefined;
      if (!run) throw new Error("workflow_step_callback_required");
      if (!done.has(name)) done.set(name, copy(await run()));
      return copy(done.get(name)) as T;
    },
    async sleep(name, duration) { sleeps.push({ name, for: duration }); },
    async sleepUntil(name, date) { sleeps.push({ name, for: Number(date) }); },
    async waitForEvent(name) {
      if (!input.events || !Object.hasOwn(input.events, name)) throw new Error(`offline_event_missing: pass events["${name}"]`);
      return copy(input.events[name]);
    },
  };
  const result = await input.execute(step, ctx);
  return { result: copy(result), calls, tables, sleeps };
}
