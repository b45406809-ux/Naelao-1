"use client";

import { DiscoverRedirect } from "@/components/discover/DiscoverRedirect";

/** /spaces moved into Discover; this keeps old links and bookmarks working. */
export default function SpacesRedirectPage() {
  return <DiscoverRedirect from="spaces" tab="spaces" />;
}
