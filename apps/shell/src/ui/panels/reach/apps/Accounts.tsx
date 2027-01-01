"use client";

import * as React from "react";
import { getConnectedAccounts, setConnectionShared, type ConnectedAccount, type SessionCredentials } from "@/lib/api";
import { t } from "@/lib/i18n/screens/panels-a";
import { Button, Row, Rows, useLoad } from "../../../kit";
import { Letter, Problem, useAct, words } from "../common";

const named = (connector: string) => words(connector.replace(/^custom-oauth:/, ""));
const whose = (item: ConnectedAccount) => item.shared ? t("panelsA.apps.shared") : item.mine ? t("panelsA.apps.mine") : item.unclaimed ? t("panelsA.apps.unclaimed") : t("panelsA.apps.theirs");

/** Whose each signed-in account is. Nothing shows while a person is alone in the Space. */
export function Accounts({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { data, reload } = useLoad(() => getConnectedAccounts(spaceId, session), [spaceId, session]);
  const { busy, error, act } = useAct();
  if (!data?.length) return null;
  return (
    <section>
      <strong>{t("panelsA.apps.who")}</strong>
      <p className="n-small n-grey">{t("panelsA.apps.whoText")}</p>
      <Rows>{data.map((item) => (
        <Row key={item.connector} lead={<Letter name={named(item.connector)} />} title={named(item.connector)} sub={whose(item)}>
          {item.can_share && <Button size="small" tone="line" busy={busy === item.connector} onClick={() => void act(item.connector, async () => { await setConnectionShared(spaceId, item.connector, !item.shared, session); await reload(); })}>{item.shared ? t("panelsA.apps.unshare") : t("panelsA.apps.share")}</Button>}
        </Row>
      ))}</Rows>
      <Problem>{error}</Problem>
    </section>
  );
}
