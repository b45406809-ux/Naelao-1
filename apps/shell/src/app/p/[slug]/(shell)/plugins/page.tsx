"use client";

import { DiscoverRedirect } from "@/components/discover/DiscoverRedirect";

/** /plugins moved into Discover; this keeps old links and bookmarks working. */
export default function PluginsRedirectPage() {
  return <DiscoverRedirect from="plugins" />;
}
