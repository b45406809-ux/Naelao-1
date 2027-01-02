"use client";

import * as React from "react";
import { addSiteMember, getMemberSite, previewMemberCheckout, publishMemberSite, removeMemberSite, removeSiteMember, startSitePayments, type MemberSite as Site } from "@/lib/api";
import { Button, Field, Input, Note, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { t as st } from "@/lib/i18n/screens/content";

const price = (cents: number, billing: string) => `$${(cents / 100).toFixed(2)}${billing === "monthly" ? ` ${st("content.site.monthly")}` : ""}`;

/** The members' website an add-on declares. Nothing is public, and no price changes, until someone here publishes it. */
export function MemberSite({ spaceId, session, botId, installId }: Scope & { botId: string; installId: string }) {
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  // A host without members' sites answers "not found": there is nothing to show then.
  const { data, reload } = useLoad(() => getMemberSite(spaceId, botId, installId, session).catch(() => null), [spaceId, session, botId, installId]);
  const [words, setWords] = React.useState<{ title: string; intro: string } | null>(null);
  const [preview, setPreview] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [product, setProduct] = React.useState("");
  if (!data) return null;
  const { title, intro } = words ?? data;
  const edited = title !== data.title || intro !== data.intro;
  const courseName = (id: string) => data.products.find((product) => product.id === id)?.name ?? id;
  const publish = (site: Site) => confirm({ title: st("content.site.publishTitle"), yes: st("content.forms.publish"),
    text: st("content.site.publishText", { list: site.products.map((product) => `${product.name} ${price(product.priceCents, product.billing)}`).join(", ") }),
    run: async () => { await publishMemberSite(spaceId, botId, installId, { title, intro, products: site.products }, session); setWords(null); await reload(); say(st("content.site.published")); } });
  return <Rows label={st("content.site.title")}>
    {data.problem && <Note tone="warn">{st("content.site.problem", { name: data.problem })}</Note>}
    {!data.products.length && !data.problem && <Note>{st("content.site.noProducts")}</Note>}
    <Field label={st("content.site.heading")}><Input value={title} maxLength={80} onChange={(event) => setWords({ title: event.target.value, intro })} /></Field>
    <Field label={st("content.site.intro")}><TextArea value={intro} maxLength={600} rows={3} onChange={(event) => setWords({ title, intro: event.target.value })} /></Field>
    <span className="n-line">
      <Button size="small" disabled={!data.ready || !data.products.length || !title.trim() || (Boolean(data.url) && !data.changed && !edited)} onClick={() => publish(data)}>{st("content.forms.publish")}</Button>
      <Button size="small" tone="line" busy={busy === "preview"} disabled={!data.products.length || Boolean(busy)} onClick={() => void act("preview", async () => {
        setPreview(preview ? "" : (await previewMemberCheckout(spaceId, botId, installId, data.products[0]!.id, session)).html);
      })}>{st("content.site.preview")}</Button>
      {data.url && <Button size="small" tone="line" busy={busy === "down"} disabled={Boolean(busy)} onClick={() => void act("down", async () => {
        await removeMemberSite(spaceId, botId, installId, session); await reload(); say(st("content.site.takenDown"));
      })}>{st("content.forms.takeDown")}</Button>}
    </span>
    {/* An empty sandbox: the preview is only looked at, so nothing in it can run or send. */}
    {preview && <iframe title={st("content.site.preview")} sandbox="" srcDoc={preview} style={{ width: "100%", height: 460, border: "1px solid var(--line)", borderRadius: 12 }} />}
    {data.url && <span className="n-line">
      <a className="n-small" style={{ overflowWrap: "anywhere", minWidth: 0 }} href={data.url} target="_blank" rel="noreferrer">{data.url}</a>
      <Button size="small" tone="line" onClick={() => void navigator.clipboard.writeText(data.url!).then(() => say(st("content.forms.copied")))}>{st("content.forms.copy")}</Button>
    </span>}
    {data.url && data.changed && <Note tone="warn">{st("content.site.changed")}</Note>}
    {data.checkout === "test" && <Note>{st("content.site.test")}</Note>}
    {data.checkout === "none" && data.ready && <span className="n-line"><Note>{st("content.site.noPayments")}</Note>
      <Button size="small" tone="line" busy={busy === "pay"} disabled={Boolean(busy)} onClick={() => void act("pay", async () => {
        window.location.assign((await startSitePayments(spaceId, botId, installId, session)).url);
      })}>{st("content.site.setUpPayments")}</Button></span>}
    {!data.ready && <Note>{st("content.site.notReady")}</Note>}
    {data.url && data.products.length > 0 && <form className="n-line" onSubmit={(event) => { event.preventDefault(); void act("add", async () => {
      await addSiteMember(spaceId, botId, installId, email, product || data.products[0]!.id, session); setEmail(""); await reload(); say(st("content.site.added"));
    }); }}>
      <Input type="email" required maxLength={200} value={email} aria-label={st("content.site.customerEmail")} placeholder={st("content.site.customerEmail")} onChange={(event) => setEmail(event.target.value)} />
      {data.products.length > 1 && <Select value={product} aria-label={st("content.site.gets")} onChange={(event) => setProduct(event.target.value)}>
        {data.products.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>}
      <Button size="small" tone="line" busy={busy === "add"} disabled={Boolean(busy)}>{st("content.site.addCustomer")}</Button>
    </form>}
    {data.members.length > 0 && <Rows label={st("content.site.buyers")}>
      {data.members.map((member) => <Row key={`${member.id}.${member.product_id}`} title={member.email} sub={`${courseName(member.product_id)} · ${st(`content.site.${member.status}`)}`}>
        {member.status === "active" && <Button size="small" tone="line" onClick={() => confirm({ title: st("content.site.removeAccess"), text: st("content.site.removeText", { email: member.email }), yes: st("content.site.removeAccess"), red: true,
          run: async () => { await removeSiteMember(spaceId, botId, installId, member.id, member.product_id, session); await reload(); } })}>{st("content.site.removeAccess")}</Button>}
      </Row>)}
    </Rows>}
    {error && <Note tone="bad">{error}</Note>}
  </Rows>;
}
