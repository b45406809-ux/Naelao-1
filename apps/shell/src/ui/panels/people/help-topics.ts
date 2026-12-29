import { normalizeSearchText } from "@/lib/help-index";

export interface Topic { id: string; title: string; text: string; words: string; to?: string; open?: string }

export const TOPICS: readonly Topic[] = [
  { id: "first-bot", title: "Get your first bot working", text: "Describe the job in your own words. The Space bot suggests a bot, you say yes, and you send it a first message. Read the answer and tell it what to change. It learns from that.", words: "start new hire create onboarding", to: "hire", open: "Hire a bot" },
  { id: "projects", title: "Work with others in a project", text: "A project is one chat with people and bots in it, plus shared files and tasks. Invite someone, choose what they may do, and write @ and a name to ask one bot. Your other chats stay private.", words: "share invite people mention together team group chat", to: "shared-projects", open: "Open projects" },
  { id: "channels", title: "Let clients reach a bot", text: "Give a bot an email address, a phone number, or a place on WhatsApp, Telegram, Slack or Discord. You decide who may write to it. Some channels cost money, and you see the price before you say yes.", words: "channel connect whatsapp telegram discord slack phone email", to: "channels", open: "Open channels" },
  { id: "plans", title: "What a plan costs and includes", text: "Your plan sets how many bots you can have, which models they use and how many credits you get each month. When you change it, you see the new price before you confirm.", words: "plan billing bill invoice upgrade price pay money", to: "plan", open: "See your plan" },
  { id: "usage", title: "Keep an eye on credits", text: "Credits are used when bots think and work. Usage shows which bot used them and on what. You get an alert at 50% and at 80% of your month.", words: "usage credits alert budget limit spend", to: "usage", open: "See usage" },
  { id: "model", title: "Pick a model and see its cost", text: "The usual model is right for most work. For hard questions choose a stronger one, or let it think longer. Both use more credits, and you see about how many before you pick.", words: "model cost credits effort ai think", to: "model", open: "Choose a model" },
  { id: "approvals", title: "What bots ask before doing", text: "Bots ask you before they send, pay, publish or delete something. You say yes or no, or answer their question. In the rules you decide what they may do alone.", words: "approval approve question safety permission yes no risky", to: "approvals", open: "See what is waiting" },
  { id: "data", title: "Take your data with you, or delete it", text: "In Settings, under Data, you can download everything of yours in one file, choose how long chats are kept, and delete your account. Deleting is for good.", words: "export download data delete account privacy", to: "settings/data", open: "Open data settings" },
  { id: "keyboard", title: "Keyboard and screen readers", text: "Enter sends and Shift with Enter starts a new line. Press Ctrl K, or Command K on a Mac, to jump anywhere. Tab moves through buttons and lists, and Escape closes what is open.", words: "keyboard shortcut accessibility a11y screen reader keys" },
];

/** Every word must match. Words in the title count most. */
export function findTopics(query: string, topics: readonly Topic[] = TOPICS): Topic[] {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  return topics.map((topic) => {
    const title = normalizeSearchText(topic.title), rest = normalizeSearchText(`${topic.text} ${topic.words}`);
    const scores = terms.map((term) => title.includes(term) ? 3 : rest.includes(term) ? 1 : 0);
    return { topic, score: scores.includes(0) ? -1 : scores.reduce<number>((sum, value) => sum + value, 0) };
  }).filter((item) => item.score >= 0).sort((a, b) => b.score - a.score).map((item) => item.topic);
}
