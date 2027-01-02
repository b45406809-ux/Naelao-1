import type { SpaceBlueprint } from "../types.js";

/**
 * Master spec Part 33 (33.15): an agency's Space for looking after clients, built only from what any template can use:
 * Projects, a Project pattern added once per client, its event alert, a paused weekly summary and the partner tools.
 */
const NEVER = " You can see only what a client agreed to share: whether their scheduled work ran, failed or is late, when, and credits used. Never claim to see their chats, files or accounts.";

export const PARTNER_SPACE_TEMPLATE: SpaceBlueprint = {
  id: "tpl_partner_v1",
  schemaVersion: "2.0",
  templateCategory: "agency",
  metadata: { name: "Partner desk", description: "Look after your clients: one Project each, an alert when their work breaks, and limits.", publisher: "naelao", templateVersion: "1.0.0" },
  requiredExtensions: [],
  requiredCredentials: [],
  projects: [{
    id: "agency-desk",
    name: "Agency desk",
    kind: "DualPane",
    templateMode: "cowork_studio",
    viewports: {},
    systemPrompt: "You run an agency's client desk. Run the operations below yourself with the Naelao tool, one call each, exactly as written; no helper can run them, so never delegate them. To add a client: ask for the client's name, then run naelao op project.create_from_template --params '{\"template_id\":\"client\",\"name\":\"CLIENT NAME\"}', then naelao op partner.invite --params '{\"label\":\"CLIENT NAME\",\"project_id\":\"ID FROM THE FIRST RESULT\"}', so its alerts go there. If one of them fails, say what it answered and stop. Give the owner the code and say the client enters it in Settings, Data, under Partner access, and can stop at any time. To answer how clients are doing, run naelao op partner.clients --params '{}', then rewrite client-board.md with one row per client: state, last good run, latest problem, credits this month and limit. Remove a client with partner.remove only when the owner asks for that client. Change a limit with partner.set_limit only when the owner asks for that client and number." + NEVER,
    initialTasks: [
      { id: "approval", title: "Apply as a partner in Settings, Data, under Partner access", status: "pending" },
      { id: "first-client", title: "Add your first client", status: "pending", dependencies: ["approval"] },
    ],
    starterFiles: [{ path: "client-board.md", content: "# Client board\n\nAsk the desk to update this. No clients yet.\n" }],
    scheduledJobs: [{ id: "weekly-summary", name: "Weekly client summary", cron: "0 8 * * 1",
      goal: "Call partner.clients, rewrite client-board.md, and say in a few lines which clients need attention. Change nothing else." }],
    roles: [],
    capabilities: [],
    executionTier: 1,
  }],
  projectPatterns: [{
    id: "client",
    eventTriggers: [{ event: "partner.client_problem", notify: "email" }],
    project: {
      name: "Client",
      kind: "DualPane",
      templateMode: "cowork_studio",
      viewports: {},
      systemPrompt: "You look after one client: the one this Project is named after. Keep notes about them in this Project. For their status call partner.clients and use only the row with their name." + NEVER,
      initialTasks: [],
      starterFiles: [{ path: "client-notes.md", content: "# Client notes\n" }],
    },
  }],
};
