"use client";

import * as React from "react";
import { t } from "@/lib/i18n/translator";
import { useActiveSpace } from "@/lib/active-space-context";
import { Button, More, PanelHead, Row, Rows, SearchField } from "../kit";
import { useShell } from "../shell/ShellData";
import { useSession } from "../shell/SessionContext";
import { TOPICS, findTopics, helperQuestion } from "./people/help-topics";
import type { PanelProps } from "./registry";

export default function Help({ small }: PanelProps) {
  const { go, href, spaceId } = useShell();
  const { ask, showChat } = useSession();
  const { supportContact: contact } = useActiveSpace();
  const [find, setFind] = React.useState("");
  const found = findTopics(find), wanted = find.trim();
  if (small) return <><PanelHead title="Help" /><Rows>{TOPICS.slice(0, 4).map((item) => <Row key={item.id} title={item.title} onOpen={() => go(item.to && spaceId ? item.to : "help")} />)}</Rows></>;
  return (
    <>
      <PanelHead title="How can we help?" />
      <div className="n-stack" style={{ marginTop: 14 }}>
        <SearchField placeholder="Search help" value={find} onChange={setFind} />
        <div>{found.map((item) => <More key={item.id} title={item.title}><div className="n-stack" style={{ gap: 10 }}><p style={{ maxWidth: "62ch" }}>{item.text}</p>{item.to && item.open ? <div><Button size="small" tone="line" onClick={() => go(item.to!)}>{item.open}</Button></div> : null}</div></More>)}</div>
        {found.length ? null : <p className="n-grey">Nothing about that here yet.</p>}
        <Rows>
          {spaceId ? <Row title={wanted ? `Ask the Naelao helper about “${wanted}”` : "Ask the Naelao helper"} sub="Your Space bot answers, using these help pages"><Button size="small" tone="line" onClick={() => { if (wanted) ask(helperQuestion(wanted)); showChat(); }}>Ask</Button></Row> : null}
          <Row title="All help pages" sub="Readable without signing in"><a className="n-btn line small" href={href("docs")} target="_blank" rel="noreferrer">Open</a></Row>
          <Row title={t("a11y.title")}><a className="n-btn line small" href={href("accessibility")} target="_blank" rel="noreferrer">Open</a></Row>
          {contact ? <Row title="Talk to a person" sub="Tell us what you tried and what happened"><a className="n-btn line small" href={/^(https?:|mailto:)/i.test(contact) ? contact : `mailto:${contact}`}>Write to us</a></Row> : null}
        </Rows>
      </div>
    </>
  );
}
