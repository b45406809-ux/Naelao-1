import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import { LiveTick, sameData } from "../../../live";
import { assistantMailApi, listChannelExtensionInbox, listChannelExtensionInstallations, type AssistantMailMessage, type SessionCredentials } from "@/lib/api";
import { errorText } from "../common";
import { fromClient, fromMail, merge, type Item } from "./items";

type Page = { items: Item[]; next: (() => Promise<Page>) | null };
export interface Addon { id: string; name: string; botId: string; channels: string[] }
/** What to read: whose mail (undefined = the Space bot) and on which channel. */
export interface Source { bots: Array<string | undefined>; only?: string | undefined; query: string }

/** A few at a time, so a Space with many bots doesn't flood the server. */
async function each<A, B>(items: A[], run: (item: A) => Promise<B>): Promise<PromiseSettledResult<B>[]> {
  const out: PromiseSettledResult<B>[] = [];
  for (let at = 0; at < items.length; at += 3) out.push(...await Promise.allSettled(items.slice(at, at + 3).map(run)));
  return out;
}
export function useInbox(spaceId: string, session: SessionCredentials, source: Source) {
  const [items, setItems] = React.useState<Item[] | null>(null);
  const [addons, setAddons] = React.useState<Addon[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [partly, setPartly] = React.useState(false);
  const [next, setNext] = React.useState<Array<() => Promise<Page>>>([]);
  const [busy, setBusy] = React.useState(false);
  const turn = React.useRef(0);
  const { only, query } = source;
  const key = JSON.stringify([source.bots, only, query]);
  const wanted = React.useRef(source);
  wanted.current = source;

  const load = React.useCallback(async (quiet = false) => {
    const mine = quiet ? turn.current : ++turn.current, { bots } = wanted.current;
    const mail = async (botId: string | undefined, cursor?: string): Promise<Page> => {
      const page = await assistantMailApi<{ data: AssistantMailMessage[]; next_cursor: string | null }>(spaceId, session, { action: "messages", ...(botId ? { projectId: botId } : {}), query, ...(cursor ? { cursor } : {}) });
      return { items: page.data.map((one) => fromMail(one, botId)), next: page.next_cursor ? () => mail(botId, page.next_cursor!) : null };
    };
    const clients = async (addon: Addon, cursor?: { before: number; beforeId: string }): Promise<Page> => {
      const page = await listChannelExtensionInbox(spaceId, addon.botId, addon.id, session, cursor);
      const after = page.next_before !== null && page.next_before_id ? { before: page.next_before, beforeId: page.next_before_id } : null;
      return { items: page.events.map((event) => fromClient(event, addon, addon.botId)), next: after ? () => clients(addon, after) : null };
    };
    const real = bots.filter((id): id is string => id !== undefined);
    const lists = await each(real, async (botId) => (await listChannelExtensionInstallations(spaceId, botId, session)).map((one): Addon => ({ id: one.instance_id, name: one.name, botId, channels: one.channels.map((channel) => channel.provider) })));
    const found = lists.flatMap((result) => result.status === "fulfilled" ? result.value : []).filter((addon) => !only || addon.channels.includes(only));
    const jobs: Array<() => Promise<Page>> = [...(only ? [] : bots.map((id) => () => mail(id))), ...found.map((addon) => () => clients(addon))];
    const pages = await each(jobs, (job) => job());
    if (mine !== turn.current) return;
    const good = pages.flatMap((page) => page.status === "fulfilled" ? [page.value] : []), bad = [...pages, ...lists].find((page) => page.status === "rejected");
    // A quiet read adds what is new and keeps the older pages already asked for.
    if (quiet) {
      const fresh = good.reduce<Item[]>((all, page) => merge(all, page.items), []).filter((item) => !only || item.channel === only);
      setItems((now) => { const next = merge(now ?? [], fresh); return sameData(now, next) ? now : next; });
      return;
    }
    setAddons(found);
    setPartly(Boolean(bad) && good.length > 0);
    setError(bad && good.length === 0 ? errorText((bad as PromiseRejectedResult).reason, t("bots.loadMsgs")) : null);
    setItems(good.reduce<Item[]>((all, page) => merge(all, page.items), []).filter((item) => !only || item.channel === only));
    setNext(good.flatMap((page) => page.next ? [page.next] : []));
  }, [spaceId, session, only, query]);

  React.useEffect(() => { void load(); return () => { turn.current++; }; }, [load, key]);
  const tick = React.useContext(LiveTick);
  const seen = React.useRef(tick), reading = React.useRef(false);
  React.useEffect(() => {
    if (seen.current === tick) return;
    seen.current = tick;
    if (reading.current) return;
    reading.current = true;
    void load(true).catch(() => {}).finally(() => { reading.current = false; });
  }, [tick, load]);
  const more = async () => {
    const mine = turn.current;
    setBusy(true);
    const pages = await each(next, (job) => job());
    if (mine === turn.current) {
      const good = pages.flatMap((page) => page.status === "fulfilled" ? [page.value] : []);
      setItems((now) => good.reduce((all, page) => merge(all, page.items), now ?? []).filter((item) => !only || item.channel === only));
      // A page that failed stays available for another try.
      setNext(pages.flatMap((page, index) => page.status === "rejected" ? [next[index]!] : page.value.next ? [page.value.next] : []));
    }
    setBusy(false);
  };
  return { items, addons, error, partly, reload: load, more: next.length ? more : null, busy };
}
