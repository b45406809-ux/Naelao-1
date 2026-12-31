/** P24.08: the Project replies running at once in one Space. A slot expires by itself if a reply never ends.
 *  ponytail: waiting chats ask again, so turns are roughly fair rather than first come first served. */
import { traced } from "@naelao/tracing";
export function projectReplySlot(namespace: DurableObjectNamespace, spaceId: string, configured?: string) {
  const limit = Math.max(1, Number.parseInt(configured ?? "", 10) || 5);
  const key = `project-replies:${spaceId}`;
  return async (): Promise<(() => Promise<void>) | null> => {
    const stub = namespace.get(namespace.idFromName(key));
    const holder = crypto.randomUUID();
    const send = (path: string, body: unknown) => traced(stub).fetch(new Request(`http://concurrency-do/${path}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    try {
      const answer = await (await send("acquire", { key, holder_id: holder, limit, ttl_ms: 10 * 60_000 })).json() as { granted?: boolean };
      if (answer.granted === false) return null;
    } catch {
      return async () => {}; // The limit is for fairness, not safety: a reply still runs if it cannot be read.
    }
    return async () => { await send("release", { key, holder_id: holder }).catch(() => undefined); };
  };
}
