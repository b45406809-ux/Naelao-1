import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// D14-07: a v2 internal token is bound to the request body, so verifyInternalRequest refuses a request
// whose body has already been read. A function that reads before it verifies (directly or through a
// helper that verifies) must read a clone.
describe("internal token is verified before the body is consumed", () => {
  it("no function reads a request body and then verifies the same request", () => {
    const files = execSync("git ls-files 'workers/*/src/*.ts'").toString().split("\n")
      .filter((f) => f && !/\.test\./.test(f));
    const walk = (node: ts.Node, visit: (n: ts.Node) => void) => { visit(node); node.forEachChild((c) => walk(c, visit)); };
    const enclosing = (node: ts.Node) => { let fn = node.parent; while (fn && !ts.isFunctionLike(fn)) fn = fn.parent; return fn; };
    const nameOf = (fn: ts.Node) => ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) ? fn.name?.getText()
      : ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText() : undefined;
    const requestArg = (call: ts.CallExpression) => call.arguments.map((a) => a.getText())
      .find((a) => a === "c" || a === "c.req.raw" || a === "request" || a === "req");

    const offenders: string[] = [];
    for (const worker of new Set(files.map((f) => f.split("/")[1]))) {
      const sources = files.filter((f) => f.startsWith(`workers/${worker}/`)).map((file) => {
        const source = readFileSync(file, "utf8");
        return { file, source, tree: ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true) };
      });
      // Names that verify a request they are handed, followed transitively within the worker.
      const verifiers = new Set(["verifyInternalRequest"]);
      for (let grew = true; grew;) {
        grew = false;
        for (const { tree } of sources) walk(tree, (node) => {
          if (!ts.isCallExpression(node) || !verifiers.has(node.expression.getText().replace(/^this\./, ""))) return;
          if (!requestArg(node) && node.expression.getText() !== "verifyInternalRequest") return;
          const fn = enclosing(node);
          const name = fn && nameOf(fn);
          // A Durable Object's fetch() buffers and rebuilds its request before it verifies.
          if (name && name !== "fetch" && !verifiers.has(name)) { verifiers.add(name); grew = true; }
        });
      }
      for (const { file, source, tree } of sources) walk(tree, (node) => {
        if (!ts.isCallExpression(node) || !verifiers.has(node.expression.getText().replace(/^this\./, ""))) return;
        const target = node.expression.getText() === "verifyInternalRequest" ? node.arguments[0]!.getText() : requestArg(node);
        const fn = enclosing(node);
        if (!target || !fn) return;
        const names = target === "c" || target === "c.req.raw" ? ["c.req.raw", "c.req"] : [target];
        walk(fn, (other) => {
          if (!ts.isCallExpression(other) || other.pos >= node.pos) return;
          const call = other.expression;
          const reads = ts.isPropertyAccessExpression(call) && /^(json|text|arrayBuffer|formData|parseBody)$/.test(call.name.text)
            ? names.includes(call.expression.getText())
            : /^readBounded\w+$/.test(call.getText()) && !!other.arguments[0] && names.includes(other.arguments[0].getText());
          // The Durable Object entry point buffers and rebuilds its request before any handler runs.
          const rebuilt = /request = new Request\(request, \{ body: (bytes|text) \}\)/.test(source.slice(other.end, other.end + 400))
            || source.slice(other.pos - 60, other.pos).includes("request = new Request(request, { body:");
          if (reads && !rebuilt) offenders.push(`${file}:${tree.getLineAndCharacterOfPosition(other.getStart()).line + 1}`);
        });
      });
    }
    expect([...new Set(offenders)].sort()).toEqual([]);
  }, 60_000); // parses every worker source file
});
