// D11.G4 / 11.G4: in-app help index. Static articles; search matches every term in the title, summary or tags, with
// title hits ranked first. Pure so the search rules are tested without a DOM.

export interface HelpArticle {
  id: string;
  title: string;
  summary: string;
  tags: readonly string[];
  href?: string;
}

export const HELP_ARTICLES: readonly HelpArticle[] = [
  { id: "first-bot", title: "Create your first bot", summary: "Start a bot, send it a first message, and check its answer.", tags: ["onboarding", "bot", "start"], href: "/new" },
  { id: "chats", title: "Chats and group chats", summary: "Talk to one bot, or add several bots to a group chat and mention them with @.", tags: ["chat", "group", "mention"] },
  { id: "channels", title: "Connect a channel", summary: "Link WhatsApp, Telegram, Discord or Slack so customers can reach a bot.", tags: ["channel", "whatsapp", "telegram", "discord", "slack"] },
  { id: "plans", title: "Plans and billing", summary: "See your plan, what it includes, and how a change is quoted before you confirm it.", tags: ["plan", "billing", "invoice", "upgrade"], href: "/plan" },
  { id: "usage-alerts", title: "Usage alerts", summary: "Get warned when your monthly credits reach 50% and 80%.", tags: ["usage", "credits", "alert", "budget"], href: "/usage" },
  { id: "model-choice", title: "Choose a model and see the cost", summary: "Pick a model for a bot and check the estimated credit cost of a request first.", tags: ["model", "cost", "credits", "effort"] },
  { id: "approvals", title: "Approvals and questions", summary: "Bots ask before risky actions. Approve, decline or answer from the approvals list.", tags: ["approval", "question", "safety"], href: "/approvals" },
  { id: "export", title: "Export your data", summary: "Download what a user or Space owns, and how account deletion works.", tags: ["export", "data", "delete", "privacy"] },
  { id: "keyboard", title: "Keyboard and screen readers", summary: "Send with Enter, add a new line with Shift+Enter, and move through lists with the keyboard.", tags: ["accessibility", "keyboard", "a11y"] },
  { id: "status", title: "Service status", summary: "Check whether Naelao is working normally and read incident updates.", tags: ["status", "incident", "outage"] },
];

export function normalizeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function searchHelpArticles(query: string, articles: readonly HelpArticle[] = HELP_ARTICLES): HelpArticle[] {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...articles];
  const scored: Array<{ article: HelpArticle; score: number }> = [];
  for (const article of articles) {
    const title = normalizeSearchText(article.title);
    const rest = normalizeSearchText([article.summary, ...article.tags].join(" "));
    let score = 0;
    let matchesAll = true;
    for (const term of terms) {
      if (title.includes(term)) score += 3;
      else if (rest.includes(term)) score += 1;
      else { matchesAll = false; break; }
    }
    if (matchesAll) scored.push({ article, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.article);
}
