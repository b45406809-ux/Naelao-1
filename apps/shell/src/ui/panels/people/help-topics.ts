// Naelao's help pages. The Help panel, the public /docs page and the Naelao helper all read this one list,
// so every claim here must match what the app does today.

import { t as guide } from "@/lib/i18n/screens/guide";
import { t } from "@/lib/i18n/screens/people";
import { API_URL } from "@/lib/api/core";
import { normalizeSearchText } from "@/lib/help-index";
import type { PanelId } from "../registry";

export interface Topic { id: string; title: string; text: string; words: string; panels?: readonly PanelId[]; to?: string; open?: string }

const ENGLISH: readonly Topic[] = [
  { id: "first-bot", title: "Get your first bot working", text: "Choose Hire a bot, give it a name and a job in your own words, and set how many credits it may use a day. It starts with no apps and asks before anything risky. Send it a first message, read the answer and tell it what to change. You can also talk it through with the Space bot first.", words: "start new hire create onboarding add make agent", panels: ["hire"], to: "hire", open: "Hire a bot" },
  { id: "layout", title: "Chats, tabs and finding your way", text: "Each page is a session: a chat plus tabs beside it. Use Add to the canvas to add tabs that fit that chat. Sessions lists your conversations, and you can search them.", words: "screen canvas panel tab session conversation history chat navigate where find", panels: ["sessions"], to: "sessions", open: "See sessions" },
  { id: "team", title: "Your bots and their settings", text: "Team lists your bots and what they do. In a bot's settings you change its name, job and limits, pause it, copy it, give it to someone or delete it. A deleted bot can be brought back for 30 days.", words: "bot crew rename job pause delete restore copy settings edit", panels: ["team", "botset"], to: "bots", open: "See your bots" },
  { id: "dashboard", title: "See how the work is going", text: "The dashboard shows this week's numbers and the crew right now. You can add tabs for what is coming up today, who worked when and what finished recently.", words: "dashboard week today timeline crew status overview done outcomes", panels: ["dashboard", "week", "crew", "today", "worked", "finished"], to: "dashboard", open: "Open the dashboard" },
  { id: "analytics", title: "Results over time", text: "Analytics shows runs, credits, problems and how often bots needed you, over the period you choose. You can save it as a spreadsheet.", words: "analytics report chart statistics failures export spreadsheet", panels: ["analytics"], to: "analytics", open: "Open analytics" },
  { id: "tickets", title: "What needs you", text: "Tickets shows what waits for you, what bots are working on and what is done. You can ask a bot to stop work it is doing.", words: "tickets tasks waiting stop cancel needs me suggestion", panels: ["tickets"], to: "tickets", open: "See tickets" },
  { id: "approvals", title: "Approve what bots do", text: "A bot stops before it pays, sends or publishes something, and waits for your yes or no. The rest of its work goes on. What you decided is kept, with your reason.", words: "approval approve question safety permission yes no risky confirm", panels: ["approvals"], to: "approvals", open: "See what is waiting" },
  { id: "rules", title: "Decide what bots may do alone", text: "Approval rules say which actions a bot always asks about and which it never needs to ask about, for all bots or for one. Limits such as the largest payment, messages a day and quiet hours hold even when you say yes. Set limits in Settings, under Safety.", words: "rules limits autonomy allow ask alone spending cap quiet hours safety", panels: ["rules"], to: "settings/safety", open: "Open safety settings" },
  { id: "projects", title: "Work with others in a project", text: "A project is one chat, one set of files and one task list for the people and bots who work on the same thing. Write @ and a name to ask one bot. Your other chats stay private. A deleted project can be restored for 30 days.", words: "share shared mention together team collaborate", panels: ["projects"], to: "shared-projects", open: "Open projects" },
  { id: "project-people", title: "People, bots and tasks in a project", text: "Inside a project, the People tab is where you invite a person or add a bot. A bot gets read only, add files or full access. More access needs a yes from the bot's owner. Everyone in the project sees its task list.", words: "invite member access role add bot task board leave remove", panels: ["people", "board"] },
  { id: "members", title: "Invite people to your Space", text: "In Members, owners and admins invite someone by email as a viewer, member or admin. The invite link works for 7 days, for that address only. Nobody can read someone else's private chats.", words: "invite member team role viewer admin owner user access remove suspend email", panels: ["members", "clients"], to: "members", open: "See members" },
  { id: "spaces", title: "Spaces", text: "A Space is one business. It holds that business's bots, files and people, and they do not cross to another Space by themselves. In Spaces you can switch, make a new one or split one into parts.", words: "space business company switch create department parts", panels: ["spaces"], to: "spaces", open: "See your Spaces" },
  { id: "discover", title: "Find bots and add-ons", text: "Discover shows bots, add-ons, workflows, skills and ready-made Spaces you can try.", words: "discover marketplace template extension plugin addon install browse", panels: ["discover"], to: "discover", open: "Open Discover" },
  { id: "files", title: "Files and what bots make", text: "Files holds what people and bots make, and what you upload. You can open a file, ask for a change, bring back an earlier version, download or delete it. The Brief tab shows the latest thing a bot or project made.", words: "file upload download document sheet page image brief quote version restore", panels: ["files", "brief"], to: "files", open: "Open files" },
  { id: "knowledge", title: "Teach bots from your documents", text: "Add text, a PDF, a Word, Excel or PowerPoint file, a picture or a web page to Knowledge, and bots can look it up. A web page can be checked again for changes, which can use credits.", words: "knowledge learn teach document search website price list source", panels: ["knowledge"], to: "knowledge", open: "Open knowledge" },
  { id: "memory", title: "What bots remember", text: "Memory shows what bots remember about you, what they learned for the team and your own words. You can add, change, remove and download it. What is learned for the team needs a yes first.", words: "memory remember forget fact preference words language", panels: ["memory"], to: "memory", open: "Open memory" },
  { id: "tasks", title: "Follow a job step by step", text: "Open a bot and add the Tasks tab to see the steps of a job, what runs in the background and what it handed to helpers.", words: "task progress steps background running status stuck", panels: ["tasks"] },
  { id: "apps", title: "Connect apps and websites", text: "In Apps you connect an account so bots can use it, and choose which bots may read or change things there. For a website you sign in once on a safe screen; the bot does not see the password.", words: "app connector integration connect account oauth key website login password gmail calendar", panels: ["apps"], to: "connectors", open: "Open apps" },
  { id: "channels", title: "Let clients reach a bot", text: "Channels is where people reach your bots: email, phone, WhatsApp, Telegram, Slack, Discord or a chat button on your website. You choose which bot answers. For phone you use your own Twilio or Telnyx account or a number Naelao offers, and you see the price before buying.", words: "channel connect email phone sms text call voice number website widget slack discord client customer", panels: ["channels"], to: "channels", open: "Open channels" },
  { id: "messaging", title: "WhatsApp and Telegram", text: "Connect Telegram or WhatsApp to talk to your bots from your phone, or to let clients write to them. Open Channels and pick one; it gives you a code or a link to follow. Meta may charge for messages from your own WhatsApp Business number.", words: "whatsapp telegram messaging phone chat link qr botfather meta", panels: ["whatsapp", "telegram"], to: "channels", open: "Open channels" },
  { id: "inbox", title: "Messages from clients", text: "The Inbox holds email and messages from clients and shows what still needs you. You can answer a client yourself, add a note for your team, or write a new email.", words: "inbox email client customer reply mail conversation draft", panels: ["inbox"], to: "inbox", open: "Open the inbox" },
  { id: "activity", title: "Activity and alerts", text: "Activity lists what happened, newest first. In Settings, under Alerts, you choose browser and email alerts, quiet hours and a daily summary.", words: "activity notification alert bell history summary email quiet", panels: ["activity", "replay"], to: "notifications", open: "See activity" },
  { id: "schedules", title: "Run work on a schedule", text: "Tell a bot what to do and when, for example every day or every week. Schedules shows what is planned and what bots started by themselves. Scheduled work uses credits.", words: "schedule daily weekly hourly recurring repeat timer reminder automate later", panels: ["sched"], to: "schedules", open: "Open schedules" },
  { id: "workflows", title: "Work that runs in steps", text: "Describe a workflow in one sentence, or build it from exact steps. A new one only reads and asks you before it acts, until you allow more.", words: "workflow automation steps runs pipeline", panels: ["workflows"], to: "workflows", open: "Open workflows" },
  { id: "helpers", title: "Helpers for big jobs", text: "When a job is big, a bot can split it between helpers. Open a bot and add the Helpers tab to see what each one does and to tell them something.", words: "helper sub agent split delegate team parallel", panels: ["helpers"] },
  { id: "deepsolve", title: "Deep Solve for hard problems", text: "On Growth and Business, open a bot and add the Deep Solve tab. Write the problem and a budget in credits. A planner splits it between many workers, you watch them live, and Stop all ends it.", words: "deep solve hard problem research planner workers budget", panels: ["deepsolve"] },
  { id: "skills", title: "Skills", text: "A skill is a set of steps a bot keeps so it does a job the same way next time. Open a bot and add the Skills tab to read, teach, add from a file or delete skills.", words: "skill ability teach learn how to", panels: ["skills"] },
  { id: "computers", title: "Computers and folders", text: "You can connect your own computer and pick one folder a bot may use. It needs Node 22 and the Naelao program. You can also connect a rented computer from Agent37, which bills you directly.", words: "computer laptop local folder bridge install rented agent37 machine", panels: ["computers", "local"], to: "computers", open: "Open computers" },
  { id: "computer-view", title: "Watch a bot's screen", text: "When a bot opens a website or uses a computer, the Computer view tab lets you watch. Where it is allowed, you can use the mouse and keyboard yourself.", words: "screen watch take over browser control remote desktop", panels: ["computer"] },
  { id: "code", title: "Terminal and code", text: "For technical work, the Terminal tab shows commands a bot ran in this session. The Code tab shows its code files and changes from helpers that wait for your check.", words: "terminal command shell code developer changes review repository", panels: ["terminal", "code"] },
  { id: "web", title: "See pages a bot made", text: "When a bot makes a web page or a small app, the Web preview tab shows it. You can load it again or open it in a new tab.", words: "web preview page site app build", panels: ["web"] },
  { id: "model", title: "Pick a model and see its cost", text: "Open a bot and add the Model & context tab. Choose the model, how long it thinks and, for some models, a faster speed. Stronger choices use more credits, and you see an estimate when one is known. You can also shorten a full chat.", words: "model cost credits effort ai think speed context full", panels: ["model"] },
  { id: "usage", title: "Keep an eye on credits", text: "Credits are used when bots think and work. Usage shows which bot used them and on what. Only owners and admins see it. You can turn on an alert for when credits pass 80% under Settings, Alerts.", words: "usage credits alert budget limit spend where go", panels: ["usage"], to: "usage", open: "See usage" },
  { id: "plans", title: "What a plan costs and includes", text: "Your plan sets how many bots you can have, which models they use and how many credits you get each month. Owners and admins change it, and see the price before they confirm. Buying extra credits, changing the card and invoices are not available here yet.", words: "plan billing bill invoice upgrade downgrade cancel price pay money card", panels: ["plan"], to: "plan", open: "See your plan" },
  { id: "settings", title: "Account and settings", text: "Settings has your name, the language bots answer in, light or dark look, alerts, safety and data. Under AI, owners and admins can add their own OpenRouter key; OpenRouter then bills them for answers.", words: "settings account profile name language theme dark light appearance sign out own api key openrouter", panels: ["settings"], to: "settings", open: "Open settings" },
  { id: "data", title: "Take your data with you, or delete it", text: "In Settings, under Data, you can download your data in one file and delete your account. Deleting is for good. Owners and admins choose there how long chats in the Space are kept.", words: "export download data delete account privacy retention keep chats", to: "settings/data", open: "Open data settings" },
  { id: "keyboard", title: "Keyboard shortcuts", text: "Enter sends and Shift with Enter starts a new line. Press Ctrl K, or Command K on a Mac, to search and jump anywhere. Escape closes the search.", words: "keyboard shortcut accessibility a11y keys" },
  { id: "api-keys", title: "API keys", text: "The owner can create a key so their own program can message a bot and read the reply. Choose the bot, what it may do and its limits. The secret is shown once. You can replace or revoke it.", words: "api key developer program integrate token", panels: ["apikeys"], to: "api-keys", open: "Open API keys" },
  { id: "api-docs", title: "Using the API", text: `Send "Authorization: Bearer KEY" to ${API_URL}/v1/public. GET /bots lists bots. POST /bots/BOT/messages with {"message": "..."} returns chat_id and run_id; add chat_id to go on. Under /bots/BOT/chats/CHAT, GET /runs/RUN gives the reply and /messages the chat. GET /usage gives requests and credits per day. A key sees only its own chats. 429 means a limit was reached.`, words: "api docs documentation developer endpoint rest curl request reference integrate key usage", panels: ["apikeys"], to: "api-keys", open: "Open API keys" },
  { id: "help", title: "Get help", text: "Search these help pages, or ask the Naelao helper: your Space bot answers using them. If something is wrong, write to support where a link is shown.", words: "help support contact person problem docs guide", panels: ["help"], to: "help", open: "Open Help" },
];

// The page shows and searches the reader's language. The notes sent to a model stay the English ones above.
const TITLES = {
  "first-bot": "people.help.t.first-bot",
  "layout": "people.help.t.layout",
  "team": "people.help.t.team",
  "dashboard": "people.help.t.dashboard",
  "analytics": "people.help.t.analytics",
  "tickets": "people.help.t.tickets",
  "approvals": "people.help.t.approvals",
  "rules": "people.help.t.rules",
  "projects": "people.help.t.projects",
  "project-people": "people.help.t.project-people",
  "members": "people.help.t.members",
  "spaces": "people.help.t.spaces",
  "discover": "people.help.t.discover",
  "files": "people.help.t.files",
  "knowledge": "people.help.t.knowledge",
  "memory": "people.help.t.memory",
  "tasks": "people.help.t.tasks",
  "apps": "people.help.t.apps",
  "channels": "people.help.t.channels",
  "messaging": "people.help.t.messaging",
  "inbox": "people.help.t.inbox",
  "activity": "people.help.t.activity",
  "schedules": "people.help.t.schedules",
  "workflows": "people.help.t.workflows",
  "helpers": "people.help.t.helpers",
  "deepsolve": "people.help.t.deepsolve",
  "skills": "people.help.t.skills",
  "computers": "people.help.t.computers",
  "computer-view": "people.help.t.computer-view",
  "code": "people.help.t.code",
  "web": "people.help.t.web",
  "model": "people.help.t.model",
  "usage": "people.help.t.usage",
  "plans": "people.help.t.plans",
  "settings": "people.help.t.settings",
  "data": "people.help.t.data",
  "keyboard": "people.help.t.keyboard",
  "api-keys": "people.help.t.api-keys",
  "api-docs": "people.help.t.api-docs",
  "help": "people.help.t.help",
} as const;
const OPENS = {
  "Hire a bot": "people.help.o.hire",
  "Open API keys": "people.help.o.apiKeys",
  "Open Discover": "people.help.o.discover",
  "Open Help": "people.help.o.help",
  "Open analytics": "people.help.o.analytics",
  "Open apps": "people.help.o.apps",
  "Open channels": "people.help.o.channels",
  "Open computers": "people.help.o.computers",
  "Open data settings": "people.help.o.data",
  "Open files": "people.help.o.files",
  "Open knowledge": "people.help.o.knowledge",
  "Open memory": "people.help.o.memory",
  "Open projects": "people.help.o.projects",
  "Open safety settings": "people.help.o.safety",
  "Open schedules": "people.help.o.schedules",
  "Open settings": "people.help.o.settings",
  "Open the dashboard": "people.help.o.dashboard",
  "Open the inbox": "people.help.o.inbox",
  "Open workflows": "people.help.o.workflows",
  "See activity": "people.help.o.activity",
  "See members": "people.help.o.members",
  "See sessions": "people.help.o.sessions",
  "See tickets": "people.help.o.tickets",
  "See usage": "people.help.o.usage",
  "See what is waiting": "people.help.o.approvals",
  "See your Spaces": "people.help.o.spaces",
  "See your bots": "people.help.o.bots",
  "See your plan": "people.help.o.plan",
} as const;
const TEXTS = {
  "first-bot": "guide.text.first-bot",
  "layout": "guide.text.layout",
  "team": "guide.text.team",
  "dashboard": "guide.text.dashboard",
  "analytics": "guide.text.analytics",
  "tickets": "guide.text.tickets",
  "approvals": "guide.text.approvals",
  "rules": "guide.text.rules",
  "projects": "guide.text.projects",
  "project-people": "guide.text.project-people",
  "members": "guide.text.members",
  "spaces": "guide.text.spaces",
  "discover": "guide.text.discover",
  "files": "guide.text.files",
  "knowledge": "guide.text.knowledge",
  "memory": "guide.text.memory",
  "tasks": "guide.text.tasks",
  "apps": "guide.text.apps",
  "channels": "guide.text.channels",
  "messaging": "guide.text.messaging",
  "inbox": "guide.text.inbox",
  "activity": "guide.text.activity",
  "schedules": "guide.text.schedules",
  "workflows": "guide.text.workflows",
  "helpers": "guide.text.helpers",
  "deepsolve": "guide.text.deepsolve",
  "skills": "guide.text.skills",
  "computers": "guide.text.computers",
  "computer-view": "guide.text.computer-view",
  "code": "guide.text.code",
  "web": "guide.text.web",
  "model": "guide.text.model",
  "usage": "guide.text.usage",
  "plans": "guide.text.plans",
  "settings": "guide.text.settings",
  "data": "guide.text.data",
  "keyboard": "guide.text.keyboard",
  "api-keys": "guide.text.api-keys",
  "api-docs": "guide.text.api-docs",
  "help": "guide.text.help",
} as const;
const WORDS = {
  "first-bot": "guide.words.first-bot",
  "layout": "guide.words.layout",
  "team": "guide.words.team",
  "dashboard": "guide.words.dashboard",
  "analytics": "guide.words.analytics",
  "tickets": "guide.words.tickets",
  "approvals": "guide.words.approvals",
  "rules": "guide.words.rules",
  "projects": "guide.words.projects",
  "project-people": "guide.words.project-people",
  "members": "guide.words.members",
  "spaces": "guide.words.spaces",
  "discover": "guide.words.discover",
  "files": "guide.words.files",
  "knowledge": "guide.words.knowledge",
  "memory": "guide.words.memory",
  "tasks": "guide.words.tasks",
  "apps": "guide.words.apps",
  "channels": "guide.words.channels",
  "messaging": "guide.words.messaging",
  "inbox": "guide.words.inbox",
  "activity": "guide.words.activity",
  "schedules": "guide.words.schedules",
  "workflows": "guide.words.workflows",
  "helpers": "guide.words.helpers",
  "deepsolve": "guide.words.deepsolve",
  "skills": "guide.words.skills",
  "computers": "guide.words.computers",
  "computer-view": "guide.words.computer-view",
  "code": "guide.words.code",
  "web": "guide.words.web",
  "model": "guide.words.model",
  "usage": "guide.words.usage",
  "plans": "guide.words.plans",
  "settings": "guide.words.settings",
  "data": "guide.words.data",
  "keyboard": "guide.words.keyboard",
  "api-keys": "guide.words.api-keys",
  "api-docs": "guide.words.api-docs",
  "help": "guide.words.help",
} as const;
export const TOPICS: readonly Topic[] = ENGLISH.map((topic) => ({
  ...topic,
  get title() { return t(TITLES[topic.id as keyof typeof TITLES]); },
  get text() { return guide(TEXTS[topic.id as keyof typeof TEXTS], { url: API_URL }); },
  get words() { return guide(WORDS[topic.id as keyof typeof WORDS]); },
  ...(topic.open ? { get open() { return t(OPENS[topic.open as keyof typeof OPENS]); } } : {}),
}));
const english = (id: string) => ENGLISH.find((topic) => topic.id === id)!;

const FILLER = new Set("a an and are at be can could do does for from get how i in is it me my of on or please should the this to use want what when where which who why will with would you your naelao".split(" "));
const termsOf = (query: string) => normalizeSearchText(query).split(/[^\p{L}\p{N}]+/u).filter((term) => term && !FILLER.has(term));

/** Every word must match. Words in the title count most. */
export function findTopics(query: string, topics: readonly Topic[] = TOPICS): Topic[] {
  const terms = termsOf(query);
  return topics.map((topic) => {
    const title = normalizeSearchText(topic.title), rest = normalizeSearchText(`${topic.text} ${topic.words}`);
    const scores = terms.map((term) => title.includes(term) ? 3 : rest.includes(term) ? 1 : 0);
    return { topic, score: scores.includes(0) ? -1 : scores.reduce<number>((sum, value) => sum + value, 0) };
  }).filter((item) => item.score >= 0).sort((a, b) => b.score - a.score).map((item) => item.topic);
}

/** The few topics a free question is about, best first. Unlike search, not every word has to match. */
export function relevantTopics(question: string, limit = 3): Topic[] {
  // A plural matches its singular.
  const terms = [...new Set(termsOf(question).map((term) => term.length > 3 ? term.replace(/s$/, "") : term))];
  const has = (text: string, term: string) => termsOf(text).some((word) => word === term || word === `${term}s` || (term.length > 4 && word.startsWith(term)));
  return TOPICS.map((topic) => ({ topic, score: terms.reduce((sum, term) => sum + (has(english(topic.id).title, term) ? 4 : 0) + (has(english(topic.id).words, term) ? 3 : 0) + (has(english(topic.id).text, term) ? 1 : 0), 0) }))
    .filter((item) => item.score > 1).sort((a, b) => b.score - a.score).slice(0, limit).map((item) => item.topic);
}

/** What "Ask the Naelao helper" sends: the question and only the notes about it, so it costs few tokens. */
export function helperQuestion(question: string): string {
  const notes = relevantTopics(question).map((topic) => `- ${english(topic.id).title}: ${english(topic.id).text}`);
  return [
    question.trim().slice(0, 300),
    "",
    notes.length ? "Answer in a few plain steps from these Naelao help notes. If they do not cover it, say so. Do not invent features." : "This is a question about using Naelao. If you are not sure it can do this, say so. Do not invent features.",
    ...notes,
  ].join("\n");
}
