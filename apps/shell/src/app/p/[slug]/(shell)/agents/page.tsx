"use client";

import { DiscoverRedirect } from "@/components/discover/DiscoverRedirect";

/** /agents moved into Discover; this keeps old links and bookmarks working. */
export default function AgentsRedirectPage() {
  return <DiscoverRedirect from="agents" tab="workers" />;
}
