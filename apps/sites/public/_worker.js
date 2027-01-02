// Passes /s/<key>/... and Whop's events to the spaces Worker, which draws the pages and checks who has paid. Nothing
// else is forwarded: spaces trusts identity headers, so only the headers below cross. The only cookie that crosses
// is the member's own, on the site it was set for.
const SITE = /^\/s\/([a-f0-9]{32})(\/(?:(?:buy|test-pay|chat)\/[A-Za-z0-9_-]{1,64}|lesson\/\d{1,12}|thanks|signin|signout|enter|learn|requests))?\/?$/;
const WEBHOOK = "/webhook/whop";
const PAGE = ["content-type", "origin", "cf-connecting-ip"];
const SIGNED = ["content-type", "webhook-id", "webhook-timestamp", "webhook-signature"];
const MEMBER = /(?:^|;\s*)(naelao_member=[A-Za-z0-9_.=-]{1,600})/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const webhook = url.pathname === WEBHOOK && request.method === "POST";
    const match = SITE.exec(url.pathname);
    if (!webhook && (!match || !["GET", "HEAD", "POST"].includes(request.method))) return new Response("Not found", { status: 404 });
    const headers = new Headers();
    for (const name of webhook ? SIGNED : PAGE) if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    const member = webhook ? null : MEMBER.exec(request.headers.get("cookie") ?? "")?.[1];
    if (member) headers.set("cookie", member);
    const target = webhook ? "/public-sites-webhook/whop" : `/public-sites/${match[1]}${match[2] ?? ""}${url.search}`;
    return env.SPACES.fetch(new Request(`https://spaces${target}`, {
      method: request.method, headers, redirect: "manual", body: request.method === "POST" ? request.body : undefined, duplex: "half",
    }));
  },
};
