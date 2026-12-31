// Public help pages (11.G4). Outside (shell), so no sign-in. Search is a plain form, so it works without scripts.

import type { Metadata } from "next";
import * as React from "react";
import { TOPICS, findTopics } from "@/ui/panels/people/help-topics";

export const metadata: Metadata = { title: "Naelao help", description: "How to use Naelao" };

export default function DocsPage({ searchParams }: { searchParams?: { q?: string | string[] } }) {
  const query = typeof searchParams?.q === "string" ? searchParams.q.slice(0, 100) : "";
  const found = findTopics(query, TOPICS);
  return (
    <main className="n-stack" style={{ maxWidth: 680, margin: "0 auto", padding: "32px 20px" }}>
      <h1>Naelao help</h1>
      <form className="n-line" role="search">
        <input className="n-input" type="search" name="q" defaultValue={query} aria-label="Search help" placeholder="Search help" style={{ flex: "1 1 200px", width: "auto" }} />
        <button className="n-btn dark big" type="submit">Search</button>
      </form>
      {found.length ? null : <p className="n-grey">Nothing about that here yet. Try fewer words.</p>}
      {found.map((topic) => (
        <section key={topic.id} id={topic.id}>
          <h2 style={{ fontSize: 16, marginBottom: 4 }}>{topic.title}</h2>
          <p style={{ margin: 0 }}>{topic.text}</p>
        </section>
      ))}
      <p><a className="n-link" href="/">Back to Naelao</a></p>
    </main>
  );
}
