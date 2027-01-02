import type { ExtensionManifest } from "./extensions.js";

/** What an extension will be able to do, in the facts a person needs before adding it. The app words each kind. */
export type ExtensionAccessKind = "screens" | "tables" | "screen_saves" | "stock_changes" | "workflow_tools" | "timer" | "channels" | "chat_saves" | "apps" | "events" | "public_forms" | "member_site" | "member_pages" | "shared_reads";
export interface ExtensionAccessLine { kind: ExtensionAccessKind; values: string[] }

export function describeExtensionAccess(manifest: ExtensionManifest): ExtensionAccessLine[] {
  const parts = manifest.bundle?.primitives ?? [];
  const lines: Record<ExtensionAccessKind, string[]> = { screens: [], tables: [], screen_saves: [], stock_changes: [], workflow_tools: [], timer: [], channels: [], chat_saves: [], apps: [], events: [], public_forms: [], member_site: [], member_pages: [], shared_reads: [] };
  for (const part of parts) {
    if (part.kind === "canvas") {
      lines.screens.push(part.id);
      for (const grant of part.gadgetReads ?? []) if (grant.from) lines.shared_reads.push(...grant.tables.map(table => {
        const recordType = grant.recordTypes?.find(item => item.table === table);
        return `${grant.from}: ${recordType ? `${recordType.typeId} (${recordType.fields.join(", ")})` : table}${grant.events ? "; change events" : ""}`;
      }));
      for (const grant of part.gadgetWrites ?? []) lines.screen_saves.push(...grant.tables.map(table => `${grant.gadgetId}.${table}: ${grant.operations.join(", ")}`));
    }
    if (part.kind === "gadget") {
      lines.tables.push(part.id);
      lines.public_forms.push(...(part.forms ?? []).map(form => `${form.title}: ${form.fields.map(field => field.label).join(", ")}`));
      if (part.site) lines.member_site.push(part.site.title);
      lines.member_pages.push(...Object.keys(part.memberPages ?? {}));
      lines.stock_changes.push(...(part.businessActions ?? []).map(action => action.id));
    }
    if (part.kind === "workflow") {
      lines.workflow_tools.push(...part.toolNames);
      if (part.schedule) lines.timer.push(`${part.id}: ${part.schedule}`);
    }
    if (part.kind === "channel") {
      lines.channels.push(part.provider);
      if (part.saves) lines.chat_saves.push(`${part.saves.gadgetId}.${part.saves.table}: ${part.saves.fields.join(", ")}`);
    }
  }
  lines.apps.push(...(manifest.bundle?.apps ?? []).flatMap(entry => [...(entry.actions.length ? [`${entry.app}: ${entry.actions.join(", ")}`] : []),
    ...(entry.changes?.length ? [`${entry.app} (asks first): ${entry.changes.join(", ")}`] : [])]));
  lines.events.push(...(manifest.widgetSubscriptions ?? []).map(item => item.event));
  return (Object.keys(lines) as ExtensionAccessKind[]).filter(kind => lines[kind].length)
    .map(kind => ({ kind, values: [...new Set(lines[kind])] }));
}
