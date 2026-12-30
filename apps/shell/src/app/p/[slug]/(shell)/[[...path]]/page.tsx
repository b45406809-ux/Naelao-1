"use client";

import { Shell } from "@/ui/shell/Shell";

// Every signed-in address opens here; the shell reads the rest of it itself, so moving between sessions never reloads.
export default function ShellPage() {
  return <Shell />;
}
