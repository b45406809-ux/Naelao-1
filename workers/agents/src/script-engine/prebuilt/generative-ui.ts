/**
 * generative-ui — show the person a table, chart, form, checklist, diff, file card, metrics or picture in chat
 * instead of plain text. The chat draws it with Naelao's own components; nothing the bot sends is run as
 * HTML or code. A successful ui.render is added to the run's saved answer and streamed live as an AG-UI
 * CUSTOM "naelao.ui" event.
 */

import { UI_COMPONENTS, validateUiRender } from "@naelao/agent-sdk";
import type { PrebuiltScript } from "./index.js";
import { workspaceFileExists } from "./r2-workspace.js";

export const generativeUi: PrebuiltScript = {
  name: "generative-ui",
  description: "Show structured results in the chat as a table, chart, form, progress checklist, diff, file card, metrics row or picture.",
  domain: "comms",
  requires_tier: 1,
  paramHints: {
    "ui.render": `{component: ${UI_COMPONENTS.join("|")}, props} — table {title?, columns:string[], rows:cell[][]}; `
      + "chart {title?, kind:bar|line|pie, labels:string[], series:[{name, values:number[]}]}; "
      + "form {title?, fields:[{name, label, type:text|number|select|checkbox|textarea, options?, required?, value?}], submitLabel?} (the person's answers come back as their next message); "
      + "progress {title?, items:[{label, status:todo|doing|done|failed}]}; diff {path?, before, after}; "
      + "file {name, path?, url?(https or /relative), size?, mime?}; metrics {title?, items:[{label, value, delta?}]}; image {path, alt?, title?} shows a picture from your files. Max 64 KB. "
      + "Use it when the answer is data a person would rather scan than read; still write a one-line summary in your answer.",
  },
  operations: {
    async "ui.render"(args, ctx) {
      const checked = validateUiRender(args);
      if (!checked.ok) throw new Error(`ui.render: ${checked.error}`);
      // A card for a file that was never written tells the person it exists.
      const shown = checked.render;
      const path = shown.component === "file" || shown.component === "image" || shown.component === "audio" ? shown.props.path : undefined;
      if (path && !await workspaceFileExists(ctx, path)) throw new Error(`ui.render: there is no file at ${path}; create it first, or leave it out`);
      return { shown: true, component: checked.render.component };
    },
  },
};
