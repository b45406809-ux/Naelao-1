"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { acceptPartnerLink, endPartnerLink, listPartnerLinks, previewPartnerLink } from "@/lib/api/partner-clients";
import { Button, Field, Input, More, Note, Row, Rows, plainError, useFeedback, useLoad } from "../../kit";
import { PartnerApply } from "./PartnerApply";
import type { Scope } from "./parts";

/**
 * The part of the partner program the app keeps (spec Part 33, 33.15): who sees this Space's bot status, accepting
 * or stopping that, and applying to be a partner. A partner's own client work is the "Partner desk" template.
 */
export function PartnerAccess({ spaceId, session }: Scope) {
  const { say, confirm } = useFeedback();
  const links = useLoad(() => listPartnerLinks(spaceId, session), [spaceId]);
  const [entered, setEntered] = React.useState("");
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState("");
  const accept = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = entered.trim();
    setBusy(true); setError("");
    try {
      const { partner } = await previewPartnerLink(spaceId, session, value);
      confirm({ title: t("panelsB.cli.shareQ", { name: partner }), text: t("panelsB.cli.shares"), yes: t("panelsB.cli.share"), run: async () => {
        await acceptPartnerLink(spaceId, session, value); setEntered(""); say(t("panelsB.cli.sharing", { name: partner })); await links.reload();
      } });
    } catch (cause) { setError(plainError(cause, t("panelsB.cli.badCode"))); } finally { setBusy(false); }
  };
  return (
    <More title={t("panelsB.cli.access")}>
      <div className="n-stack">
        {links.data?.length ? <Rows label={t("panelsB.cli.seenBy")}>{links.data.map((link) => (
          <Row key={link.id} title={link.partner} sub={[t("panelsB.cli.shares"), link.cap_credits ? t("panelsB.cli.limited", { limit: link.cap_credits }) : null].filter(Boolean).join(" ")}>
            <Button size="small" tone="line" onClick={() => confirm({ title: t("panelsB.cli.stopQ", { name: link.partner }), yes: t("panelsB.cli.stop"), red: true,
              run: async () => { await endPartnerLink(spaceId, session, link.id); await links.reload(); } })}>{t("panelsB.cli.stop")}</Button>
          </Row>))}</Rows> : null}
        <form className="n-line" onSubmit={(event) => void accept(event)}>
          <Field label={t("panelsB.cli.code")}><Input value={entered} maxLength={100} required onChange={(event) => setEntered(event.target.value)} /></Field>
          <Button type="submit" tone="line" disabled={busy || !entered.trim()}>{t("panelsB.cli.next")}</Button>
        </form>
        {error ? <Note tone="bad">{error}</Note> : null}
        <PartnerApply spaceId={spaceId} session={session} />
      </div>
    </More>
  );
}
