"use client";

import * as React from "react";
import { disconnectAccount, getConnectedAccounts, renameAccount, setConnectionShared, type ConnectedAccount, type SessionCredentials } from "@/lib/api";
import { t } from "@/lib/i18n/screens/panels-a";
import { Button, Input, Row, Rows, useFeedback, useLoad } from "../../../kit";
import { Letter, Problem, useAct, words } from "../common";

const named = (connector: string) => words(connector.replace(/^custom-oauth:/, ""));
const title = (item: ConnectedAccount) => item.label ?? named(item.connector);
const whose = (item: ConnectedAccount) => item.shared ? t("panelsA.apps.shared") : item.mine ? t("panelsA.apps.mine") : item.unclaimed ? t("panelsA.apps.unclaimed") : t("panelsA.apps.theirs");

/** Whose each signed-in account is. Nothing shows while a person is alone in the Space. */
export function Accounts({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { data, reload } = useLoad(() => getConnectedAccounts(spaceId, session), [spaceId, session]);
  const { busy, error, act } = useAct();
  // Nothing to say to a person who is alone here.
  if (!data?.some((item) => item.can_share || !item.mine)) return null;
  return (
    <section>
      <strong>{t("panelsA.apps.who")}</strong>
      <p className="n-small n-grey">{t("panelsA.apps.whoText")}</p>
      <Rows>{data.map((item) => (
        <Row key={item.connector} lead={<Letter name={named(item.connector)} />} title={title(item)} sub={whose(item)}>
          {item.can_share && <Button size="small" tone="line" busy={busy === item.connector} onClick={() => void act(item.connector, async () => { await setConnectionShared(spaceId, item.connector, !item.shared, session); await reload(); })}>{item.shared ? t("panelsA.apps.unshare") : t("panelsA.apps.share")}</Button>}
        </Row>
      ))}</Rows>
      <Problem>{error}</Problem>
    </section>
  );
}

/** One app's accounts: what each is called, whose it is, and taking one off without touching the others. */
export function AppAccounts({ spaceId, session, app, onChange }: { spaceId: string; session: SessionCredentials; app: string; onChange: () => Promise<void> }) {
  const { data, reload } = useLoad(() => getConnectedAccounts(spaceId, session), [spaceId, session]);
  const { busy, error, act } = useAct();
  const { confirm } = useFeedback();
  const [editing, setEditing] = React.useState<{ connector: string; label: string } | null>(null);
  const own = (data ?? []).filter((item) => item.app === app || app.endsWith(`:${item.app}`));
  if (!own.length) return <Problem>{error}</Problem>;
  const save = () => editing && void act(editing.connector, async () => { await renameAccount(spaceId, editing.connector, editing.label, session); setEditing(null); await reload(); });
  const remove = (item: ConnectedAccount) => confirm({ title: t("panelsA.apps.disconnectQ", { name: title(item) }), text: t("panelsA.apps.disconnectText"), yes: t("panelsA.apps.disconnect"), red: true,
    run: async () => { await disconnectAccount(spaceId, item.connector, session); await reload(); await onChange(); } });
  return (
    <>
      <Rows label={t("panelsA.apps.accounts")}>{own.map((item) => editing?.connector === item.connector
        ? (
          <form className="n-line" key={item.connector} onSubmit={(event) => { event.preventDefault(); save(); }}>
            <Input autoFocus aria-label={t("panelsA.apps.name")} maxLength={60} value={editing.label} onChange={(event) => setEditing({ connector: item.connector, label: event.target.value })} />
            <Button size="small" tone="dark" type="submit" busy={busy === item.connector}>{t("panelsA.apps.save")}</Button>
          </form>
        ) : (
          <Row key={item.connector} title={title(item)} sub={whose(item)}>
            {item.can_manage && <>
              <Button size="small" tone="line" onClick={() => setEditing({ connector: item.connector, label: item.label ?? "" })}>{t("panelsA.apps.rename")}</Button>
              <Button size="small" tone="line" onClick={() => remove(item)}>{t("panelsA.apps.disconnect")}</Button>
            </>}
          </Row>
        ))}</Rows>
      <Problem>{error}</Problem>
    </>
  );
}
