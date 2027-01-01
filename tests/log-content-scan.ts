/** Reads every console call in the workers and shared packages for tests/log-content.test.ts. */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

export const ROOT = resolve(__dirname, "..");
const SAFE_NAME = /(^|_)(id|ids|status|code|count|ms|seq|at|type|kind|phase|length|size|bytes)$|(Id|Status|Code|Count|Ms|At|Length)$|^(i|n|attempt|retry|channel|platform|provider|model|route|method|queue|step|stage|outcome|mode|tier|ok|operation|service|version|deferred|reconciled|failed|saved|accepted|created|truncated|undefined|String|JSON|Object|Number|Boolean|Math|Date)$/;
const SAFE_CALL = /^(errorLabel|safePath|safeErrorName|currentTrace|Date\.now|Math\.\w+|.*\.toISOString)$/;
const LOG_CALL = /^(console\.(log|warn|error|info|debug)|(log|logger)\.(debug|info|warn|error)|createLogger\(.*\)\.\w+)$/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return /^(node_modules|dist|\.wrangler|test|__tests__)$/.test(entry.name) ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name) && path.includes("/src/") ? [path] : [];
  });
}

/** Every value a log call writes that is not safe by its name, as "file: expression". */
export function unsafe(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const bad = (value: string) => found.push(`${file}: ${value}`);
  const check = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isTypeNode(node) || ts.isTypeOfExpression(node) || ts.isPrefixUnaryExpression(node)) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (SAFE_CALL.test(callee)) return;
      if (ts.isPropertyAccessExpression(node.expression)) check(node.expression.expression);
      else if (!SAFE_NAME.test(callee)) bad(`${callee}()`);
      node.arguments.forEach(check);
    } else if (ts.isPropertyAccessExpression(node)) {
      if (!SAFE_NAME.test(node.name.text)) bad(node.getText());
    } else if (ts.isIdentifier(node)) {
      if (!SAFE_NAME.test(node.text)) bad(node.text);
    } else if (ts.isPropertyAssignment(node)) check(node.initializer);
    else if (ts.isShorthandPropertyAssignment(node)) check(node.name);
    else if (ts.isConditionalExpression(node)) { check(node.whenTrue); check(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.PlusToken || operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) { check(node.left); check(node.right); }
      else if (operator === ts.SyntaxKind.AmpersandAmpersandToken) check(node.right);
    } else ts.forEachChild(node, check);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && LOG_CALL.test(node.expression.getText())) node.arguments.forEach(check);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

export const found = () => [...new Set(["workers", "packages"].flatMap((root) => sources(join(ROOT, root)))
  .flatMap((path) => unsafe(relative(ROOT, path), readFileSync(path, "utf8"))))].sort();
