// Same-origin entry for live answers. Forwards to the private naelao-demo-chat Worker with the
// visitor's IP (set by Cloudflare, so it cannot be faked from the page). Requests from other
// sites are refused.
export async function onRequestPost({ request, env }) {
  const host = new URL(request.url).host;
  const origin = request.headers.get("origin") || request.headers.get("referer") || "";
  let ok = false; try { ok = new URL(origin).host === host; } catch {}
  if (!ok || request.headers.get("x-demo") !== "1") return Response.json({ live: false, reason: "origin" }, { status: 403 });
  const body = await request.text();
  if (body.length > 6000) return Response.json({ live: false, reason: "too_big" }, { status: 413 });
  return env.CHAT.fetch("https://chat/chat", {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-client-ip": request.headers.get("cf-connecting-ip") || "unknown" },
  });
}
