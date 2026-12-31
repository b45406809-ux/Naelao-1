// D24.M1.4 type tests (compile-only). A renamed or re-typed public name fails `pnpm typecheck` here.
import type { ApiResult, Bot, Chat, Message, NaelaoClient } from "../src/index.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type Result<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

export type Naming = [
  Expect<Equal<Bot["id"], string>>,
  Expect<Equal<Bot["project_id"], string | undefined>>,
  Expect<Equal<Chat["id"], string>>,
  Expect<Equal<Chat["thread_id"], string | undefined>>,
  Expect<Equal<Result<NaelaoClient["bots"]["get"]>, ApiResult<Bot>>>,
  Expect<Equal<Result<NaelaoClient["chats"]["get"]>, ApiResult<Chat>>>,
  Expect<Equal<Result<NaelaoClient["chats"]["create"]>, ApiResult<Chat>>>,
  Expect<Equal<Result<NaelaoClient["chats"]["messages"]>, ApiResult<Message[]>>>,
  Expect<Equal<Result<NaelaoClient["chats"]["send"]>, ApiResult<Message>>>,
  Expect<Equal<Extract<keyof NaelaoClient, "projects" | "threads">, never>>,
];
