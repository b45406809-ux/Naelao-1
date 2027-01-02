import { EXTENSION_SITE_COLUMNS, extensionMemberPageTables } from "./extension-site.js";
import type { ExtensionManifest } from "./extensions.js";
import { validateExtensionManifest } from "./extensions.js";
import { isTimedWorkflowSchedule, TIMED_WORKFLOW_TOOLS } from "./extension-timers.js";

/** The rules a Naelao host applies when it installs an extension into one Project. The host and the SDK both call
 * these, so a package that passes on your machine is not refused for its shape when you install it. */
const PROJECT_WORKFLOW_CAPABILITIES = ["group.read", "group.post", "group.members", "group.write_file"];
export const PROJECT_INSTALL_CAPABILITIES = Object.freeze(["extension.project_canvas", "extension.gadget.read", "extension.gadget.write",
  "extension.gadget.business_action", "extension.workflow", "extension.workflow.schedule", "channel.invoke", "extension.channel.save", "extension.public.form", "extension.member.site", "extension.member.pages", "extension.apps.read", "extension.apps.change", "events.subscribe", ...PROJECT_WORKFLOW_CAPABILITIES]);

/** Throws `Error(code)` for the first rule the manifest breaks. */
export function checkProjectInstallRules(manifest: ExtensionManifest): void {
  const requiredCapabilities = new Set<string>();
  const bundle = manifest.bundle;
  const primitives = bundle?.primitives ?? [];
  if (!bundle || !primitives.length || primitives.some(item => !["canvas", "gadget", "channel", "workflow"].includes(item.kind))
    || manifest.containers?.length || manifest.daemons.length || manifest.commands.length
    || manifest.declaredPermissions.some(permission => permission !== "events.subscribe"))
    throw new Error("project_bundle_primitive_not_supported");
  if (bundle.primitives.some(item => item.kind === "canvas" || item.kind === "gadget")) requiredCapabilities.add("extension.project_canvas");
  if (bundle.primitives.some(item => item.kind === "canvas" && (item.gadgetReads?.length ?? 0) > 0)) requiredCapabilities.add("extension.gadget.read");
  if (bundle.primitives.some(item => item.kind === "canvas" && (item.gadgetWrites?.length ?? 0) > 0)) requiredCapabilities.add("extension.gadget.write");
  if (bundle.primitives.some(item => item.kind === "gadget" && (item.businessActions?.length ?? 0) > 0)) requiredCapabilities.add("extension.gadget.business_action");
  if (bundle.primitives.some(item => item.kind === "workflow")) requiredCapabilities.add("extension.workflow");
  for (const item of bundle.primitives) if (item.kind === "workflow" && item.schedule !== undefined) {
    if (!isTimedWorkflowSchedule(item.schedule)) throw new Error("workflow_schedule_invalid");
    if (item.toolNames.some(name => !TIMED_WORKFLOW_TOOLS.includes(name))) throw new Error("workflow_schedule_tools_not_allowed");
    requiredCapabilities.add("extension.workflow.schedule");
  }
  // What a workflow may do in a shared Project is declared by name, so the installer approves each one.
  for (const item of bundle.primitives) if (item.kind === "workflow")
    for (const name of item.toolNames) if (PROJECT_WORKFLOW_CAPABILITIES.includes(name)) requiredCapabilities.add(name);
  if (bundle.primitives.some(item => item.kind === "channel")) requiredCapabilities.add("channel.invoke");
  for (const item of bundle.primitives) if (item.kind === "channel" && item.saves) {
    const { gadgetId, table, fields } = item.saves;
    const gadget = bundle.primitives.find(part => part.kind === "gadget" && part.id === gadgetId);
    if (!gadget || gadget.kind !== "gadget" || item.provider === "phone") throw new Error("channel_saves_target_invalid");
    const schema = [gadget.schemaSql ?? "", ...(gadget.migrations ?? []).map(migration => migration.up)].join("\n");
    if ([table, ...fields, "outside_content"].some(name => !new RegExp(`\\b${name}\\b`, "i").test(schema))) throw new Error("channel_saves_columns_missing");
    requiredCapabilities.add("extension.channel.save");
  }
  for (const item of bundle.primitives) if (item.kind === "gadget" && item.forms !== undefined) {
    const schema = [item.schemaSql ?? "", ...(item.migrations ?? []).map(migration => migration.up)].join("\n");
    for (const form of item.forms) if ([form.table, ...form.fields.map(field => field.name), "outside_content"]
      .some(name => !new RegExp(`\\b${name}\\b`, "i").test(schema))) throw new Error("extension_form_columns_missing");
    requiredCapabilities.add("extension.public.form");
  }
  const needs = (item: { schemaSql?: string; migrations?: readonly { up: string }[] }, table: string, columns: readonly string[]) => {
    const schema = [item.schemaSql ?? "", ...(item.migrations ?? []).map(migration => migration.up)].join("\n");
    const definition = new RegExp(`CREATE TABLE\\s+(?:IF NOT EXISTS\\s+)?${table}\\s*\\(([\\s\\S]*?)\\)\\s*(?:;|$)`, "i").exec(schema)?.[1];
    if (!definition || columns.some(column => !new RegExp(`\\b${column}\\b`, "i").test(definition))) throw new Error("extension_site_columns_missing");
  };
  const columnsIn = (item: Parameters<typeof needs>[0], roles: Record<string, string>) => {
    for (const [role, table] of Object.entries(roles)) needs(item, table, EXTENSION_SITE_COLUMNS[role] ?? []);
  };
  if (bundle.primitives.filter(item => item.kind === "gadget" && item.site !== undefined).length > 1) throw new Error("extension_site_only_one");
  for (const item of bundle.primitives) if (item.kind === "gadget") {
    if (item.site) { columnsIn(item, item.site.tables); requiredCapabilities.add("extension.member.site"); }
    if (item.memberPages) {
      for (const page of extensionMemberPageTables(item.memberPages)) needs(item, page.table, page.columns);
      requiredCapabilities.add("extension.member.pages");
    }
    if (item.shared) columnsIn(item, Object.fromEntries(item.shared.map(table => [`shared:${table}`, table])));
  }
  const names = (tool: string) => bundle.primitives.some(item => item.kind === "workflow" && item.toolNames.includes(tool));
  const reads = Boolean(bundle.apps?.some(entry => entry.actions.length)), changes = Boolean(bundle.apps?.some(entry => entry.changes?.length));
  if (names("extension.app.call") !== reads || names("extension.app.request") !== changes) throw new Error("extension_apps_and_workflow_must_match");
  if (reads) requiredCapabilities.add("extension.apps.read");
  if (changes) requiredCapabilities.add("extension.apps.change");
  if (manifest.widgetSubscriptions?.length) requiredCapabilities.add("events.subscribe");
  if (manifest.capabilityRequirements.length !== requiredCapabilities.size || manifest.capabilityRequirements.some(item => !requiredCapabilities.has(item)))
    throw new Error("project_bundle_capability_declaration_mismatch");
  if (manifest.widgetSubscriptions?.length ? !manifest.declaredPermissions.includes("events.subscribe") : manifest.declaredPermissions.length > 0)
    throw new Error("widget_event_permission_declaration_mismatch");
  const workflowIds = new Set(bundle.primitives.filter(item => item.kind === "workflow").map(item => item.id));
  if ((bundle.workerRoles ?? []).some(role => role.principal !== "project_member" || role.execution !== "worker" || !["workflow_step", "tool"].includes(role.invocation)
    || role.primitiveIds.some(id => !workflowIds.has(id)))) throw new Error("extension_worker_role_runtime_not_supported");
  const providerAllowlist = new Set(["whatsapp", "telegram", "slack", "discord", "email", "phone"]);
  const channels = bundle.primitives.filter(item => item.kind === "channel");
  const requirements = bundle.connections ?? [];
  if (channels.some(item => !providerAllowlist.has(item.provider) || !item.connectionId || !requirements.some(connection => connection.id === item.connectionId && connection.provider === item.provider && connection.required))
    || requirements.some(connection => !providerAllowlist.has(connection.provider) || !channels.some(channel => channel.kind === "channel" && channel.connectionId === connection.id)))
    throw new Error("channel_connections_must_be_declared_host_managed_and_used");
  for (const primitive of primitives) {
    if (primitive.kind === "canvas" && (primitive.layout !== "CanvasMount" || primitive.dynamicPage || primitive.permissions.length
        // A screen that declares table reads or writes names those capabilities, and no other.
        || primitive.capabilityRequirements.some(item => !(item === "extension.gadget.read" && primitive.gadgetReads?.length)
          && !(item === "extension.gadget.write" && primitive.gadgetWrites?.length))))
      throw new Error("canvas_requires_project_mount_and_no_unreviewed_capabilities");
    if (primitive.kind === "gadget") {
      const hasBusinessActions = (primitive.businessActions?.length ?? 0) > 0;
      if (primitive.scope !== "PROJECT_BOUND" || (!hasBusinessActions && (primitive.permissions.length || primitive.capabilityRequirements.length))
        || (hasBusinessActions && (primitive.capabilityRequirements.length !== 1 || primitive.capabilityRequirements[0] !== "extension.gadget.business_action"
          || primitive.permissions.length !== primitive.businessActions!.length)))
        throw new Error("gadget_requires_project_bound_scope_and_reviewed_business_action_capability");
    }
    if (primitive.kind === "workflow") {
      if (primitive.steps.length) throw new Error("workflow_multi_entry_steps_not_supported_use_execute_entry");
      if (primitive.permissions.length || primitive.capabilityRequirements.length
        || primitive.toolNames.some(name => !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)))
        throw new Error("workflow_requires_owner_reviewed_installed_tool_names");
      const gadgetOperations = primitive.toolNames.filter(name => name.startsWith("extension.gadget."));
      if (gadgetOperations.some(name => !["extension.gadget.list", "extension.gadget.get", "extension.gadget.insert", "extension.gadget.update", "extension.gadget.delete"].includes(name))
        || (gadgetOperations.length > 0 && !primitives.some(item => item.kind === "gadget")))
        throw new Error("workflow_gadget_operation_requires_declared_gadget");
    }
  }
}

export function validateProjectInstallManifest(value: unknown): ExtensionManifest {
  return validateExtensionManifest(value, { gatekeeperCapabilities: [...PROJECT_INSTALL_CAPABILITIES] });
}

const HTML = /^\.\/[A-Za-z0-9._-]{1,128}\.html$/;
const SCRIPT = /^\.\/[A-Za-z0-9._-]{1,128}\.(?:ts|js)$/;

/** Which files an install must send: exactly these, no more. */
export function projectInstallFiles(manifest: ExtensionManifest): Set<string> {
  const primitives = manifest.bundle?.primitives ?? [];
  return new Set([
    ...primitives.flatMap(item => item.kind === "canvas" ? [item.component] : item.kind === "channel" ? [item.handlerScript]
      : item.kind === "workflow" ? [item.entry] : []),
    ...(manifest.widgetSubscriptions ?? []).map(item => item.component),
  ]);
}

/** The first problem with the files sent alongside a manifest, as the host's error code, or null. */
export function checkProjectInstallArtifacts(manifest: ExtensionManifest, value: unknown): string | null {
  const primitives = manifest.bundle?.primitives ?? [];
  if (primitives.some(item => item.kind === "canvas" && !HTML.test(item.component))
    || !primitives.some(item => ["canvas", "gadget", "channel", "workflow"].includes(item.kind))) return "extension_artifact_declaration_invalid";
  if (primitives.some(item => item.kind === "gadget" && (item.businessActions?.length ?? 0) > 0) && !primitives.some(item => item.kind === "canvas"))
    return "extension_business_action_canvas_required";
  // A table's store is set up from a screen of the same package, so one without a screen cannot be installed.
  if (primitives.some(item => item.kind === "gadget") && !primitives.some(item => item.kind === "canvas")) return "extension_gadget_canvas_required";
  if (!value || typeof value !== "object" || Array.isArray(value)) return "extension_artifacts_required";
  if (primitives.some(item => item.kind === "channel" && !SCRIPT.test(item.handlerScript))) return "extension_channel_artifact_invalid";
  const required = projectInstallFiles(manifest), sent = Object.keys(value);
  if (sent.length !== required.size || sent.some(path => !required.has(path))) return "extension_artifacts_must_match_manifest";
  return null;
}

/** Plain explanations for the codes above and the commonest manifest refusals. */
const HINTS: Readonly<Record<string, string>> = {
  extension_draft_tool_not_allowed: "A draft's workflow may only use its own tables, notify.owner, search, document tools and reads of apps in bundle.apps.",
  extension_draft_part_not_allowed: "A draft takes screens, tables and workflows only: no chat channels, resources, dependencies, shared folders or settings.",
  project_bundle_primitive_not_supported: "A Project install takes canvas, gadget, channel and workflow parts only. Remove containers, daemons, commands and any declaredPermissions other than events.subscribe.",
  workflow_schedule_invalid: "schedule is a five-field UTC cron that runs at most every 15 minutes: the minute is one number, or */15 to */59.",
  workflow_schedule_tools_not_allowed: "A scheduled workflow may only use its own tables, notify.owner, search and document tools. It may read the apps declared in bundle.apps. To send or change something it uses extension.app.request, which waits for a person.",
  project_bundle_capability_declaration_mismatch: "capabilityRequirements must list exactly what the parts need: extension.project_canvas (canvas or gadget), extension.gadget.read (canvas gadgetReads), extension.gadget.write (canvas gadgetWrites), extension.gadget.business_action, extension.workflow, extension.workflow.schedule (a workflow schedule), channel.invoke, extension.channel.save (channel saves), extension.public.form (gadget forms), extension.member.site (a gadget site), extension.member.pages (gadget memberPages), extension.apps.read (bundle apps actions), extension.apps.change (bundle apps changes), events.subscribe, and each group.* tool a workflow names.",
  channel_saves_target_invalid: "A channel's saves must name a gadget of this extension. Phone channels cannot save yet.",
  extension_form_columns_missing: "The table named in a form needs every listed field and an outside_content TEXT column, which the host fills in.",
  invalid_extension_site: "A gadget's site: a title, an optional intro and tables { products, members }, each a different table.",
  invalid_extension_member_pages: "A gadget's memberPages: any of lessons { lessons, progress }, chat { chat }, list { title, items } and requests { title, requests, fields }, naming its tables.",
  extension_site_only_one: "An extension may have one site.",
  extension_site_columns_missing: "The tables need these columns: products(id, name, description, price_cents, billing), lessons(id, product_id, section, position, title, body, video_url), chat(id, product_id, author, body, outside_content), progress(id, member, lesson_id, outside_content), members(id, email, product_id, status, outside_content), items(id, product_id, email, title, body, link), requests(id, email, status, reply, outside_content and one per field).",
  invalid_extension_forms: "A gadget's forms: 1 to 3, each with a unique id, a title, an optional intro, a table and 1 to 12 fields.",
  invalid_extension_form_field: "A form field needs name, label and type (text, long_text, email, phone, number, yes_no or choice). Only choice takes options.",
  extension_form_asks_for_secret: "A public form may not ask for passwords, card or bank numbers, codes, keys or identity numbers.",
  channel_saves_columns_missing: "The table named in saves needs every listed field and an outside_content TEXT column, which the host fills in.",
  extension_apps_and_workflow_must_match: "A workflow names extension.app.call in toolNames when bundle.apps lists actions, and extension.app.request when it lists changes. Declare both or neither.",
  widget_event_permission_declaration_mismatch: "declaredPermissions is [\"events.subscribe\"] when you subscribe to widget events, and empty otherwise.",
  extension_worker_role_runtime_not_supported: "Every worker role must be principal project_member, execution worker, invocation workflow_step or tool, and point only at workflow parts.",
  channel_connections_must_be_declared_host_managed_and_used: "A connection can only be a chat provider (whatsapp, telegram, slack, discord, email, phone) and must be used by a channel part. Workflows cannot declare other apps yet: name the tool in toolNames instead, and the person connects the app in Naelao.",
  canvas_requires_project_mount_and_no_unreviewed_capabilities: "A canvas must use layout CanvasMount with dynamicPage false and empty permissions and capabilityRequirements. Extensions cannot publish public pages yet.",
  gadget_requires_project_bound_scope_and_reviewed_business_action_capability: "A gadget must have scope PROJECT_BOUND. Without business actions its permissions and capabilityRequirements are empty.",
  workflow_multi_entry_steps_not_supported_use_execute_entry: "Leave steps empty and export execute(step, ctx) from the entry file.",
  workflow_requires_owner_reviewed_installed_tool_names: "A workflow part has empty permissions and capabilityRequirements. What it may call goes in toolNames.",
  workflow_gadget_operation_requires_declared_gadget: "extension.gadget.* tools need a gadget part and only list, get, insert, update and delete exist.",
  extension_artifact_declaration_invalid: "Each canvas component must be a .html file in the package root, such as ./board.html.",
  extension_business_action_canvas_required: "Business actions are started from a canvas, so add one.",
  extension_gadget_canvas_required: "A package with a table needs a screen too: add a canvas.",
  extension_artifacts_required: "Send the file contents as artifacts, keyed by the paths in the manifest.",
  extension_channel_artifact_invalid: "A channel handlerScript must be a .ts or .js file in the package root.",
  extension_artifacts_must_match_manifest: "Send exactly the files the manifest names (canvas component, channel handlerScript, workflow entry, widget component): no more and no fewer.",
  "invalid_extension_contract:invalid_business_action": "Only three actions exist today: inventory.receiveStock.v1, inventory.adjustStock.v1 and inventory.listLowStock.v1, on the table inventory with columns id, quantity and version.",
  "invalid_extension_contract:invalid_channel_connection_reference": "A channel's connectionId must name a connection in bundle.connections with the same provider.",
  "invalid_extension_contract:workflow_worker_role_binding_required": "Add a workerRoles entry with the workflow's entry path, its id in primitiveIds, and invocation workflow_step.",
};
export function explainExtensionError(code: string): string | undefined {
  if (Object.hasOwn(HINTS, code)) return HINTS[code];
  const field = /unknown_field:([A-Za-z0-9_.-]{1,64})$/.exec(code)?.[1];
  return field ? `The field "${field}" is not part of the extension contract. Check the spelling, or remove it.` : undefined;
}
