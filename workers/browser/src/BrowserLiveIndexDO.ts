import { DurableObject } from "cloudflare:workers";
import { removeLiveEntry, upsertLiveEntry, visibleLiveEntries, type LiveSessionEntry } from "./browser-live.js";
import { traceClass } from "../../../packages/tracing/src/index.js";

/** One instance per person per Space (`liveIndexName`): the browser sessions they can watch. */
export class BrowserLiveIndexDO extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    const operation = new URL(request.url).pathname;
    return this.ctx.blockConcurrencyWhile(async () => {
      const list = (await this.ctx.storage.get<LiveSessionEntry[]>("sessions")) ?? [];
      const now = Date.now();
      if (operation === "/list") return Response.json({ sessions: visibleLiveEntries(list, now) });
      const body = await request.json<{ entry?: LiveSessionEntry; id?: string }>().catch(() => ({} as { entry?: LiveSessionEntry; id?: string }));
      if (operation === "/get") {
        const entry = list.find(item => item.id === body.id && item.scope.expiresAt > now);
        return entry ? Response.json({ entry }) : Response.json({ error_code: "browser_session_not_found" }, { status: 404 });
      }
      if (operation === "/upsert" && body.entry && typeof body.entry.id === "string") {
        await this.ctx.storage.put("sessions", upsertLiveEntry(list, body.entry, now));
        return Response.json({ ok: true });
      }
      if (operation === "/remove" && typeof body.id === "string") {
        await this.ctx.storage.put("sessions", removeLiveEntry(list, body.id));
        return Response.json({ ok: true });
      }
      return Response.json({ error_code: "bad_request" }, { status: 400 });
    });
  }
}
traceClass(BrowserLiveIndexDO);
