// 11.G15 / D22.W10: system messages go through the catalog. Two nets: a source scan of the covered files for
// English written in place, and a pseudo-locale run of the plain functions that word a message.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { pauseNotice } from "../pause-notice";
import { userFacingErrorMessage } from "../user-facing-errors";
import { groupMentionOutcome, groupOnlyNotice } from "../chat-send-plan";
import { planDoneFrame } from "../chat-run-stream";
import { defaultLocaleCookie, resolveUserLocale } from "../user-locale";
import { relativeTime } from "../relativeTime";
import { MESSAGES, SUPPORTED_LOCALES } from "./catalog";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

/** "all": the whole file. functions: only those declarations. calls: only the arguments of those calls. */
const COVERED: Array<{ file: string; functions?: string[]; calls?: string[] }> = [
  { file: "lib/user-facing-errors.ts" },
  { file: "lib/pause-notice.ts" },
  { file: "lib/chat-run-stream.ts" },
  { file: "lib/chat-send-plan.ts", functions: ["groupOnlyNotice", "groupMentionOutcome"] },
  { file: "ui/chat/SystemNotices.tsx" },
  { file: "ui/chat/cards.tsx", functions: ["DecisionCard", "QuestionCard", "UnfinishedCard", "LimitDialog"] },
  { file: "ui/chat/useChatEngine.ts", calls: ["setError", "setBackgroundNotice", "setUploadNotice", "setBillingWall", "userFacingErrorMessage", "patch"] },
  { file: "ui/chat/voice.tsx", calls: ["onNotice", "setError", "userFacingErrorMessage"] },
  { file: "ui/panels/work/Request.tsx", functions: ["Decision", "RequestDetail"] },
  { file: "ui/panels/work/parts.tsx", functions: ["useDecide"] },
  { file: "ui/kit.tsx", functions: ["Failed", "Loading", "plainError", "ConfirmDialog"] },
  { file: "ui/shell/Shell.tsx", functions: ["Shell"] },
];

const SKIP_ATTRS = new Set(["className", "style", "key", "role", "type", "tone", "state", "size", "data-testid", "autoComplete", "target", "rel", "name", "inputMode"]);
const prose = (text: string) => text !== "use client" && /\p{L}{2,}[ ’']+\p{L}/u.test(text) || /^\s*[A-Z][a-z]+[.!?…]?\s*$/.test(text);

function english({ file, functions, calls }: (typeof COVERED)[number]): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const names = new Set<string>();
  const visit = (node: ts.Node, on: boolean) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxAttribute(node) && SKIP_ATTRS.has(node.name.getText())) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText().split(".").pop()!;
      if (["t", "includes", "startsWith", "endsWith", "test", "has", "getElementById"].includes(callee)) return;
      if (calls?.includes(callee)) on = true;
    }
    if (ts.isBinaryExpression(node) && ["===", "!=="].includes(node.operatorToken.getText())) return;
    if (ts.isFunctionDeclaration(node) && node.name && functions?.includes(node.name.text)) { names.add(node.name.text); on = true; }
    if (on) {
      const text = ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : null;
      if (text !== null && (ts.isJsxText(node) ? /\p{L}{2}/u.test(text) : prose(text))) found.push(text.trim());
    }
    node.forEachChild((child) => visit(child, on));
  };
  visit(source, !functions && !calls);
  for (const name of functions ?? []) if (!names.has(name)) found.push(`covered function ${name} is missing`);
  return found;
}

describe("system messages are not written in place", () => {
  it.each(COVERED)("$file", (entry) => expect(english(entry)).toEqual([]));
});

describe("pseudo-locale", () => {
  const set = (lang: string) => { (globalThis as { document?: unknown }).document = { documentElement: { lang } }; };
  afterEach(() => { delete (globalThis as { document?: unknown }).document; });

  it("every plain system message comes from the catalog", () => {
    set("en-XA");
    const done = planDoneFrame({ data: { type: "done", status: "failed" }, runId: "r", accumulated: "", isUserStopped: () => false });
    const billing = planDoneFrame({ data: { type: "done", status: "failed", error_code: "quota_exceeded" }, runId: "r", accumulated: "", isUserStopped: () => false });
    const codes = ["", "rate limit", "503", "approval_expired", "run_not_found", "captcha", "workflow_compile_error", "step_exhaustion", "invalid_token", "byok_key_required", "platform_key_unavailable", "not provisioned", "space_provisioning", "context overflow", "no llm credentials", "workflow_grant_revoked"];
    const messages = [
      ...codes.map((code) => userFacingErrorMessage(code ? new Error(code) : {})),
      ...(["group", "customer", "assistant"] as const).map((kind) => pauseNotice({ paused: true, kind: kind as never, botName: "Ada" })),
      groupOnlyNotice(["Ada"]), groupMentionOutcome([]).notice, groupMentionOutcome([{ final_answer: null }]).error,
      done.failure?.message, billing.failure?.message,
    ];
    for (const message of messages) expect(message).toMatch(/^\[.*\]$/s);
  });

  it("words a limit message in the person's language", () => {
    set("ar");
    expect(userFacingErrorMessage(new Error("429"))).toMatch(/[\u0600-\u06FF]/);
  });
});

describe("languages", () => {
  it("offers ten, with right-to-left for Arabic and Urdu", () => {
    expect([...SUPPORTED_LOCALES].sort()).toEqual(["ar", "bn", "en", "es", "fr", "hi", "pt", "ru", "ur", "zh"]);
    for (const locale of SUPPORTED_LOCALES) expect(Object.values(MESSAGES[locale]).every((value) => value.trim()), locale).toBe(true);
    expect(resolveUserLocale("ur").dir).toBe("rtl");
  });

  it("takes the browser's language unless the person chose one", () => {
    expect(resolveUserLocale(undefined, "de-DE,fr;q=0.7,es-MX;q=0.9").locale).toBe("es");
    expect(resolveUserLocale(undefined, "ar-EG,en;q=0.5")).toEqual({ locale: "ar", dir: "rtl" });
    expect(resolveUserLocale("fr", "ar").locale).toBe("fr");
    expect(resolveUserLocale("xx", "zh-CN").locale).toBe("zh");
    expect(resolveUserLocale(undefined, "de").locale).toBe("en");
    expect(resolveUserLocale(undefined, "ar;q=0").locale).toBe("en");
  });

  it("the offline page carries the catalog's words", () => {
    for (const lang of SUPPORTED_LOCALES) {
      const nodes: Record<string, { textContent: string; append: () => void }> = {};
      const node = () => ({ textContent: "", append() {} });
      const doc = { getElementById: (id: string) => (nodes[id] ??= node()), createElement: node, documentElement: { lang: "en", dir: "ltr" }, cookie: `naelao_locale=${lang}`, title: "" };
      vm.runInNewContext(read("../public/offline.js"), { document: doc, navigator: { languages: ["en"] }, localStorage: { getItem: () => null } });
      expect(nodes["title"]?.textContent, lang).toBe(MESSAGES[lang]["offline.title"]);
      expect(nodes["body"]?.textContent, lang).toBe(MESSAGES[lang]["offline.body"]);
      expect(doc.documentElement.lang).toBe(lang);
    }
  });
});

describe("right to left", () => {
  it("ui.css names sides by reading direction", () => {
    const css = read("ui/ui.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css.match(/(margin|padding|border)-(left|right)\b|text-align:\s*(left|right)/g) ?? []).toEqual([]);
  });
});

const uiFiles = (dir = "ui"): string[] => readdirSync(fileURLToPath(new URL(`../../${dir}`, import.meta.url)), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? uiFiles(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.") ? [`${dir}/${entry.name}`] : []);
/** Owned by other work at the time of writing; their strings are not in the catalog yet. */
const NOT_YET = new Set(["ui/chat/useChatEngine.ts", "ui/panels/people/help-topics.ts", "ui/panels/people/MyData.tsx", "ui/panels/work/AuditLog.tsx"]);

describe("toasts", () => {
  it.each(uiFiles().filter((file) => !NOT_YET.has(file) && /\bsay\(/.test(read(file))))("%s", (file) => expect(english({ file, calls: ["say"] })).toEqual([]));
});

describe("screens of 11.G15", () => {
  it.each([{ file: "ui/panels/Approvals.tsx" }, { file: "ui/panels/work/requests.ts", functions: ["askKind", "askTitle", "outcomeOf"] }, { file: "ui/shell/NoSpace.tsx", functions: ["ConfirmEmail"] }])("$file", (entry) => expect(english(entry)).toEqual([]));
  it("closed screens are worded by the catalog", () => expect(read("ui/shell/Session.tsx")).not.toMatch(/<Shut title="|<\/?Shut[^>]*>[A-Z]/));
});

describe("dates and numbers", () => {
  it("are never formatted in a fixed or unstated language", () => {
    const bad = [...uiFiles(), "lib/relativeTime.ts"].filter((file) => !NOT_YET.has(file) && !file.endsWith("phone-words.ts"))
      .flatMap((file) => (read(file).match(/toLocale\w*String\(\s*(\)|\[\]|undefined|"en)|Intl\.\w+Format\(\s*(\[\]|undefined|"en)|Intl\.DisplayNames\(\["en"\]/g) ?? []).map((hit) => `${file}: ${hit}`));
    expect(bad).toEqual([]);
  });
  it("relative times are in the person's language", () => {
    (globalThis as { document?: unknown }).document = { documentElement: { lang: "ar" } };
    expect(relativeTime(new Date(Date.now() - 3 * 3_600_000).toISOString())).toMatch(/[\u0600-\u06FF]/);
    delete (globalThis as { document?: unknown }).document;
    expect(relativeTime(new Date(Date.now() - 3 * 3_600_000).toISOString())).toMatch(/3.*ago/);
  });
});

describe("a Space's default language", () => {
  it("applies only to someone who has not chosen, and only when the app offers it", () => {
    expect(defaultLocaleCookie("fr-CA", "", false)).toContain("naelao_locale=fr;");
    expect(defaultLocaleCookie("fr", "a=1; naelao_locale=ar", false)).toBeNull();
    expect(defaultLocaleCookie("de", "", false)).toBeNull();
    expect(defaultLocaleCookie(null, "", false)).toBeNull();
  });
});
