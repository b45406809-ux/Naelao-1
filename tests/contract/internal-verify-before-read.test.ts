import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// D14-07: a v2 internal token is bound to the request body, so verifyInternalRequest refuses a request
// whose body has already been read. A function that reads before it verifies must read a clone.
describe("internal token is verified before the body is consumed", () => {
  it("no function reads a request body and then verifies the same request", () => {
    const files = execSync("git ls-files 'workers/*/src/*.ts'").toString().split("\n")
      .filter((f) => f && !/\.test\./.test(f));
    const offenders: string[] = [];
    const walk = (node: ts.Node, visit: (n: ts.Node) => void) => { visit(node); node.forEachChild((c) => walk(c, visit)); };
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (!source.includes("verifyInternalRequest(")) continue;
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      walk(tree, (node) => {
        if (!ts.isCallExpression(node) || node.expression.getText() !== "verifyInternalRequest") return;
        const target = node.arguments[0]!.getText();
        let fn: ts.Node | undefined = node.parent;
        while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
        if (!fn) return;
        const names = target === "c.req.raw" ? ["c.req.raw", "c.req"] : [target];
        walk(fn, (other) => {
          if (!ts.isCallExpression(other) || other.pos >= node.pos) return;
          const call = other.expression;
          const reads = ts.isPropertyAccessExpression(call) && /^(json|text|arrayBuffer|formData|parseBody)$/.test(call.name.text)
            ? names.includes(call.expression.getText())
            : /^readBounded\w+$/.test(call.getText()) && !!other.arguments[0] && names.includes(other.arguments[0].getText());
          // The Durable Object entry point buffers and rebuilds its request before any handler runs.
          const rebuilt = source.slice(other.end, other.end + 200).includes("request = new Request(request, { body: bytes })");
          if (reads && !rebuilt) offenders.push(`${file}:${tree.getLineAndCharacterOfPosition(other.getStart()).line + 1}`);
        });
      });
    }
    expect([...new Set(offenders)]).toEqual([]);
  });
});
