import { t } from "@/lib/i18n/screens/people";

// 11.G3: the six starter bots a new account picks from. A test keeps this equal to the templates that ship.

export const STARTERS = [
  { id: "tpl_receptionist_v1", bot: "Receptionist", get does() { return t("people.start.receptionist"); }, task: "Read sample/enquiries.md and draft a reply to each one, offering two free times from sample/diary.csv." },
  { id: "tpl_sales_follow_up_v1", bot: "Sales follow-up", get does() { return t("people.start.sales"); }, task: "Read sample/leads.csv and draft a follow-up for each lead that is overdue." },
  { id: "tpl_support_v1", bot: "Customer support", get does() { return t("people.start.support"); }, task: "Read sample/tickets.md and draft answers from help/faq.md, listing the ones I need to handle." },
  { id: "tpl_research_v1", bot: "Research", get does() { return t("people.start.research"); }, task: "Read sample/question.md and sample/notes.md and write a one page brief with sources." },
  { id: "tpl_content_v1", bot: "Content", get does() { return t("people.start.content"); }, task: "Read sample/past-posts.md and draft three posts for next week in the same voice." },
  { id: "tpl_personal_assistant_v1", bot: "Personal Workspace", get does() { return t("people.start.personal"); }, task: "Read sample/week.md and tell me the three things I should do first, and why." },
] as const;
export type Starter = (typeof STARTERS)[number];
export const starterTitle = (starter: Starter) => starter.id === "tpl_personal_assistant_v1" ? t("people.start.personalTitle") : starter.bot;

/** The bots that starters installed. A second bot of the same name gets a number; a template leaves no job text. */
export function starterBots<B extends { name: string; description?: string | null }>(bots: readonly B[]): Array<{ bot: B; starter: Starter }> {
  return bots.flatMap((bot) => {
    const starter = bot.description ? undefined : STARTERS.find((item) => bot.name.replace(/ \d+$/, "") === item.bot);
    return starter ? [{ bot, starter }] : [];
  });
}

/** Waits for the guided task's first answer, then records it. The server measures the time. */
export async function watchFirstSuccess({ answered, record, wait = () => new Promise<void>((done) => { setTimeout(done, 3_000); }), tries = 100 }: {
  answered: () => Promise<boolean>; record: () => Promise<unknown>; wait?: () => Promise<void>; tries?: number;
}): Promise<void> {
  for (let attempt = 0; attempt < tries; attempt++) {
    await wait();
    if (await answered().catch(() => false)) { await record().catch(() => {}); return; }
  }
}
