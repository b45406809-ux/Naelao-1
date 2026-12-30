"use client";

import { AuthPage } from "@/ui/auth/AuthPage";
import { Button } from "@/ui/kit";

export default function ProductLoadError({ reset }: { error: Error; reset: () => void }) {
  return <AuthPage title="Naelao didn't load" lead="The server isn't answering right now. Your work is safe."><Button tone="dark" size="big" onClick={reset}>Try again</Button></AuthPage>;
}
