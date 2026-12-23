import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// A hook placed below an early return runs on some renders and not others, and React then takes the whole page
// down. It happened in the chat view: every chat showed "Couldn't load your workspace".
const SHELL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell/src");

function hooksAfterReturn(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const check = (body: ts.Block) => {
    let returned = false;
    const walk = (node: ts.Node) => {
      if (ts.isFunctionLike(node)) return;
      if (returned && ts.isCallExpression(node) && /^(React\.)?use[A-Z]\w*$/.test(node.expression.getText(tree))) {
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`);
      }
      ts.forEachChild(node, walk);
      // Set after the return's own expression, so `return useMemo(...)` is fine.
      if (ts.isReturnStatement(node)) returned = true;
    };
    ts.forEachChild(body, walk);
  };
  const visit = (node: ts.Node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body && ts.isBlock(node.body)) {
      const name = node.name?.getText(tree) ?? (ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(tree) : "");
      if (/^(use)?[A-Z]/.test(name)) check(node.body);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe("React hook order in the app", () => {
  it("catches a hook below an early return", () => {
    expect(hooksAfterReturn("x.tsx", "function View({ a }) { if (a) return null; React.useEffect(() => {}); return <b />; }")).toEqual(["x.tsx:1"]);
  });

  it("has no hook below an early return", () => {
    const files = (readdirSync(SHELL, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file));
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((file) => hooksAfterReturn(file, readFileSync(join(SHELL, file), "utf8")))).toEqual([]);
  });
});
