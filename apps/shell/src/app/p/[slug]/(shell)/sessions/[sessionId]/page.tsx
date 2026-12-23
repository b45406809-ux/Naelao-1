"use client";

// One assistant conversation, opened by id. Distinct from /threads/:id, which is a STRUCTURAL
// thread inside a project — a different table with a different lifecycle. Sessions are what the
// sidebar lists and what Home starts; project work lives under /projects/:id.

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Chat } from "@/components/Chat";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { useProduct } from "@/lib/product-context";
import { botChatHref } from "@/lib/bot-routes";
import { listThreads } from "@/lib/api";

export default function SessionPage() {
  const params = useParams<{ sessionId: string }>();
  const searchParams = useSearchParams();
  const { activeSpaceId, supportContact } = useActiveSpace();
  const { session } = useProductAuth();

  // Home mints the session and passes the opening line through the URL, which Chat then sends once
  // it is ready — so the landing page never needs its own copy of the chat machinery.
  //
  // Latched on the FIRST render and never re-read. This is load-bearing, not tidiness: the effect
  // below strips `q` from the address bar immediately (so a reload can't re-send), Next syncs that
  // replaceState back into useSearchParams, and Chat cannot send until its history has loaded a
  // beat later. Reading `searchParams` live meant the message was retracted before Chat was ready
  // for it — so the user typed a line on Home, landed in an empty conversation, and nothing ever
  // ran. Reported as "/new just creates a session and nothing happens", and reproduced exactly:
  // POST /sessions succeeded, POST /agent/run never fired.
  const [initial] = React.useState(() => searchParams.get("q"));
  React.useEffect(() => {
    if (!initial) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("q");
    window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  }, [initial]);

  // The Space bot replaced the projectless assistant: a session that belongs to a thread opens in
  // that thread. Sessions with no thread (older scheduled/heartbeat runs) still open here.
  const router = useRouter();
  const product = useProduct();
  const [resolved, setResolved] = React.useState(false);
  React.useEffect(() => {
    if (!session) return;
    let cancelled = false;
    listThreads(activeSpaceId, { sessionToken: session.session_token, endUserId: session.end_user_id }, { sessionId: params.sessionId })
      .then((threads) => {
        if (cancelled) return;
        const thread = threads.find((t) => t.project_id);
        if (thread?.project_id) router.replace(botChatHref(product.slug, thread.project_id, thread.id));
        else setResolved(true);
      })
      .catch(() => { if (!cancelled) setResolved(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.sessionId, session?.session_token]);

  if (!session || !resolved) return null;

  return (
    <Chat
      spaceId={activeSpaceId}
      session={{ sessionToken: session.session_token, endUserId: session.end_user_id }}
      sessionId={params.sessionId}
      title="Space bot"
      canvasMode
      supportContact={supportContact}
      {...(initial ? { initialMessage: initial } : {})}
    />
  );
}
