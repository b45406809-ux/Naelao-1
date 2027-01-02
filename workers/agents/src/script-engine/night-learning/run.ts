/** Where nightly learning meets a run and a night. The Durable Object supplies the model, the judge and the checks. */
import { learnOneNight, notesBlock, type Judge, type NightResult } from "./learn.js";
import { casesFromRun } from "./record.js";
import * as store from "./store.js";

/** A night never makes more model calls than this, whatever it finds. */
export const MAX_CALLS = 40;

/** What a run adds to its context: this person's tips, when they switched learning on. Only in a chat nobody else
 *  sees: a tip learned in private must not reach other people, and their words must not become a tip. */
export async function tipsForContext(db: D1Database, person: store.Person, privateChat: () => Promise<boolean>): Promise<string> {
  if (!(await store.readSettings(db, person))?.enabled) return "";
  return await privateChat() ? notesBlock(await store.tipsForRun(db, person)) : "";
}

export async function recordRun(db: D1Database, person: store.Person, input: {
  chatId: string; privateChat: () => Promise<boolean>; run: Parameters<typeof casesFromRun>[0]; now: number; clean: <T>(value: T) => T;
}): Promise<void> {
  if (!(await store.readSettings(db, person))?.enabled || !await input.privateChat()) return;
  const cases = input.clean(casesFromRun(input.run));
  if (cases.length) await store.addCases(db, person, input.chatId, cases, input.now);
}

export async function runNight(db: D1Database, person: store.Person, input: {
  canOpen: (chatId: string) => Promise<boolean>;
  complete: (prompt: string, sequence: number) => Promise<string>;
  judge: Judge;
  now: number;
}): Promise<NightResult> {
  const cases = await store.readCases(db, person, input.now);
  const open = new Map<string, boolean>();
  for (const item of cases) if (!open.has(item.chatId)) open.set(item.chatId, await input.canOpen(item.chatId));
  await store.dropCases(db, person, cases.filter((item) => !open.get(item.chatId)).map((item) => item.id));
  const undone = new Set((await store.listTips(db, person)).filter((tip) => tip.status !== "not_kept").map((tip) => tip.signature));
  let calls = 0;
  const result = await learnOneNight({
    cases: cases.filter((item) => open.get(item.chatId)), undone, judge: input.judge,
    complete: (prompt) => {
      if (++calls > MAX_CALLS) throw new Error("night_call_limit");
      return input.complete(prompt, calls);
    },
  });
  await store.saveNight(db, person, result, input.now);
  return result;
}

