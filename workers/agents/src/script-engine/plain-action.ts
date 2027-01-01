/** What a bot wants to do, in the words an approval is shown with: no tool names or ids. */
const PHRASES: Record<string, string> = {
  "project_journal.tell_session": "send a note to your other chats",
  "project_journal.say_in_project": "post in a project chat",
  "engine.plan_and_delegate_goal": "split a job between helpers",
  "project.create": "create a project",
  "project.create_from_template": "create a project from a template",
  "project.archive": "archive a project",
  "member.invite": "invite someone to your Space",
  "role.set_rank": "change someone's role",
  "gatekeeper.issue_capability_token": "give out an access key",
  "notify.email": "send an email",
  "announcement.publish": "publish an announcement",
  "business-email.send": "send an email",
  "mcp.call": "use a connected app",
  Bash: "run a command",
  "Bash.platform_commands": "run a command that can change things",
  "Bash.network": "send data to another website",
};

export function plainAction(name: string): string {
  if (PHRASES[name]) return PHRASES[name];
  if (name.startsWith("notify.")) return "send a message";
  if (name.startsWith("browser.")) return "act on a web page";
  const words = name.replace(/^[a-z_-]+[.:]/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._:-]+/g, " ").trim().toLowerCase();
  return words ? `do this: ${words}` : "take an action";
}
