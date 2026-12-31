"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { ApiError, listSpaceSharedDynamicPages, publishReviewedSpaceSharedDynamicPage, reviewSpaceSharedDynamicPage, unpublishSpaceSharedDynamicPage, type PublicDynamicPageReview } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Note, Row, Rows, TextArea, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { ago } from "../work/format";
import { pageDraft, pagePreview } from "./addons";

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
    title: "Put this page on the web?", text: "Anyone with the address can open it, and what they send goes to this add-on.", yes: "Publish",
    run: async () => {
      if (!review) return;
      if (review.expires_at <= Date.now()) { setReview(null); throw new Error("That took a while. Check the page again, then publish it."); }
      await publishReviewedSpaceSharedDynamicPage(spaceId, appId, session, review.review_id, review.draft);
      setReview(null); await reload(); say(t("t.published"));
    },
  });
  if (data?.off) return <span className="n-grey">This Space can&apos;t put pages on the web yet.</span>;
  return (
    <>
      {failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : !data ? <Loading rows={1} /> : data.pages.length === 0 ? <span className="n-grey">No pages yet. A page can show an offer or a form to anyone.</span> : <Rows>{data.pages.map((page) => (
        <Row key={`${page.slug}${page.artifact_sha256}`} title={page.slug} sub={`${page.status === "removed" ? "Taken down" : page.status === "published" ? "Published" : "Damaged. Take it down and publish it again."}, ${ago(page.published_at)}`}>
          {page.status !== "removed" && <Button size="small" onClick={() => confirm({ title: `Take down ${page.slug}?`, text: "People who open its address no longer see it.", yes: "Take down", red: true, run: async () => { await unpublishSpaceSharedDynamicPage(spaceId, appId, session, page.slug); await reload(); say(t("t.takenDown")); } })}>Take down</Button>}
        </Row>))}</Rows>}
      {data?.truncated && <span className="n-small n-grey">These are the newest 100.</span>}
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("check", async () => setReview(await reviewSpaceSharedDynamicPage(spaceId, appId, session, pageDraft(slug, html, form, fields)))); }}>
        <Field label="Page address" hint="Short, with letters and dashes."><Input required value={slug} maxLength={80} onChange={change(setSlug)} /></Field>
        <Field label="The page" hint="Write it as HTML, or ask a bot to write it for you."><TextArea required rows={9} spellCheck={false} value={html} onChange={change(setHtml)} /></Field>
        <Field label="Form name" hint="The same name as in the page's hidden field. Leave empty if the page has no form."><Input value={form} onChange={change(setForm)} /></Field>
        <Field label="What the form may send" hint="Field names with commas between them."><Input value={fields} onChange={change(setFields)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        {review && <iframe title={`Preview of ${review.draft.slug} from ${name}`} sandbox="" srcDoc={pagePreview(review.draft.html)} style={{ width: "100%", height: 320, border: "1px solid var(--line)", borderRadius: 14, background: "white" }} />}
        <span className="n-line"><Button type="submit" tone={review ? "line" : "dark"} busy={busy === "check"}>{review ? "Check again" : "Check the page"}</Button>{review && <Button tone="dark" onClick={publish}>Publish</Button>}</span>
      </form>
    </>
  );
}
