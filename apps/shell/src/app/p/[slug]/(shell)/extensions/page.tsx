"use client";

import { DiscoverRedirect } from "@/components/discover/DiscoverRedirect";

/** /extensions moved into Discover; this keeps old links and bookmarks working. */
export default function ExtensionsRedirectPage() {
  return <DiscoverRedirect from="extensions" />;
}
