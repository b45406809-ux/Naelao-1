"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { ApiError, listSpaceSharedDynamicPages, publishReviewedSpaceSharedDynamicPage, reviewSpaceSharedDynamicPage, unpublishSpaceSharedDynamicPage, type PublicDynamicPageReview } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Note, Row, Rows, TextArea, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { ago } from "../work/format";
import { pageDraft, pagePreview } from "./addons";
import { t as st } from "@/lib/i18n/screens/content";

const START = "<main>\n  <h1>Welcome</h1>\n  <p>Leave your email and we will write to you.</p>\n  <form>\n    <label>Email <input name=\"email\" type=\"email\"></label>\n    <button>Send</button>\n    <input type=\"hidden\" value=\"{{NAELAO_ACTION_TOKEN:signup}}\">\n  </form>\n</main>";

/** Pages an add-on shows to anyone on the web. The exact page is checked and shown before it goes out. */
export default function PublicPages({ spaceId, session, appId, name }: Scope & { appId: string; name: string }) {
  const { confirm, say } = useFeedback();
  const { busy, error, setError, act } = useAct();
  const { data, error: failed, reload } = useLoad(async () => {
    try { return { off: false, ...await listSpaceSharedDynamicPages(spaceId, appId, session) }; } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) return { off: true, pages: [], truncated: false };
      throw cause;
    }
  }, [spaceId, appId, session]);
  const [slug, setSlug] = React.useState("welcome"), [html, setHtml] = React.useState(START);
  const [form, setForm] = React.useState("signup"), [fields, setFields] = React.useState("email");
  const [review, setReview] = React.useState<PublicDynamicPageReview | null>(null);
  const change = (set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { set(event.target.value); setReview(null); setError(""); };
  const publish = () => confirm({
    title: st("content.pages.publishTitle"), text: st("content.pages.publishText"), yes: st("content.publish"),
    run: async () => {
      if (!review) return;
      if (review.expires_at <= Date.now()) { setReview(null); throw new Error(st("content.pages.expired")); }
      await publishReviewedSpaceSharedDynamicPage(spaceId, appId, session, review.review_id, review.draft);
      setReview(null); await reload(); say(t("t.published"));
    },
  });
  if (data?.off) return <span className="n-grey">{st("content.pages.off")}</span>;
  return (
    <>
      {failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : !data ? <Loading rows={1} /> : data.pages.length === 0 ? <span className="n-grey">{st("content.pages.none")}</span> : <Rows>{data.pages.map((page) => (
        <Row key={`${page.slug}${page.artifact_sha256}`} title={page.slug} sub={`${st(page.status === "removed" ? "content.pages.removed" : page.status === "published" ? "content.pages.published" : "content.pages.damaged")}, ${ago(page.published_at)}`}>
          {page.status !== "removed" && <Button size="small" onClick={() => confirm({ title: st("content.pages.takeDownTitle", { name: page.slug }), text: st("content.pages.takeDownText"), yes: st("content.pages.takeDown"), red: true, run: async () => { await unpublishSpaceSharedDynamicPage(spaceId, appId, session, page.slug); await reload(); say(t("t.takenDown")); } })}>{st("content.pages.takeDown")}</Button>}
        </Row>))}</Rows>}
      {data?.truncated && <span className="n-small n-grey">{st("content.pages.newest")}</span>}
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("check", async () => setReview(await reviewSpaceSharedDynamicPage(spaceId, appId, session, pageDraft(slug, html, form, fields)))); }}>
        <Field label={st("content.site.address")} hint={st("content.pages.addressHint")}><Input required value={slug} maxLength={80} onChange={change(setSlug)} /></Field>
        <Field label={st("content.pages.page")} hint={st("content.pages.pageHint")}><TextArea required rows={9} spellCheck={false} value={html} onChange={change(setHtml)} /></Field>
        <Field label={st("content.pages.formName")} hint={st("content.pages.formHint")}><Input value={form} onChange={change(setForm)} /></Field>
        <Field label={st("content.pages.fields")} hint={st("content.pages.fieldsHint")}><Input value={fields} onChange={change(setFields)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        {review && <iframe title={st("content.pages.preview", { slug: review.draft.slug, name })} sandbox="" srcDoc={pagePreview(review.draft.html)} style={{ width: "100%", height: 320, border: "1px solid var(--line)", borderRadius: 14, background: "white" }} />}
        <span className="n-line"><Button type="submit" tone={review ? "line" : "dark"} busy={busy === "check"}>{review ? st("content.pages.checkAgain") : st("content.pages.check")}</Button>{review && <Button tone="dark" onClick={publish}>{st("content.publish")}</Button>}</span>
      </form>
    </>
  );
}
