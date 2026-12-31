"use client";

import * as React from "react";
import { t } from "@/lib/i18n/translator";
import { useActiveSpace } from "@/lib/active-space-context";
import { Button, More, PanelHead, Row, Rows, SearchField } from "../kit";
import { useShell } from "../shell/ShellData";
import { useSession } from "../shell/SessionContext";
import { TOPICS, findTopics, helperQuestion } from "./people/help-topics";
import type { PanelProps } from "./registry";
import { t as st } from "@/lib/i18n/screens/panels-a";

export default function Help({ small }: PanelProps) {
  const { go, href, spaceId } = useShell();
  const { ask, showChat } = useSession();
  const { supportContact: contact } = useActiveSpace();
  const [find, setFind] = React.useState("");
  const found = findTopics(find), wanted = find.trim();
  if (small) return <><PanelHead title={st("panelsA.help.title")} /><Rows>{TOPICS.slice(0, 4).map((item) => <Row key={item.id} title={item.title} onOpen={() => go(item.to && spaceId ? item.to : "help")} />)}</Rows></>;
  return (
    <>
      <PanelHead title={st("panelsA.help.how")} />
      <div className="n-stack" style={{ marginTop: 14 }}>
        <SearchField placeholder={st("panelsA.help.search")} value={find} onChange={setFind} />
        <div>{found.map((item) => <More key={item.id} title={item.title}><div className="n-stack" style={{ gap: 10 }}><p style={{ maxWidth: "62ch" }}>{item.text}</p>{item.to && item.open ? <div><Button size="small" tone="line" onClick={() => go(item.to!)}>{item.open}</Button></div> : null}</div></More>)}</div>
        {found.length ? null : <p className="n-grey">{st("panelsA.help.nothing")}</p>}
        <Rows>
          {spaceId ? <Row title={wanted ? st("panelsA.help.askAbout", { question: wanted }) : st("panelsA.help.askHelper")} sub={st("panelsA.help.askSub")}><Button size="small" tone="line" onClick={() => { if (wanted) ask(helperQuestion(wanted)); showChat(); }}>{st("panelsA.help.ask")}</Button></Row> : null}
          <Row title={st("panelsA.help.allPages")} sub={st("panelsA.help.readable")}><a className="n-btn line small" href={href("docs")} target="_blank" rel="noreferrer">{st("panelsA.open")}</a></Row>
          <Row title={t("a11y.title")}><a className="n-btn line small" href={href("accessibility")} target="_blank" rel="noreferrer">{st("panelsA.open")}</a></Row>
          {contact ? <Row title={st("panelsA.help.person")} sub={st("panelsA.help.personSub")}><a className="n-btn line small" href={/^(https?:|mailto:)/i.test(contact) ? contact : `mailto:${contact}`}>{st("panelsA.help.write")}</a></Row> : null}
        </Rows>
      </div>
    </>
  );
}
