"""B11: read Talon's plain-text quotation cases into JSON, without running any of Talon's code.

    pip download talon==1.4.4 --no-deps --no-binary :all: -d /tmp/talon && tar -xzf /tmp/talon/*.tar.gz -C /tmp/talon
    python3 -I scripts/bench/talon-cases.py /tmp/talon/talon-1.4.4/tests > /tmp/talon-cases.json
    B11_CASES=/tmp/talon-cases.json pnpm --filter ./workers/email exec vitest run b11
"""
import ast, email, json, os, sys

root = sys.argv[1]
cases = []
tree = ast.parse(open(os.path.join(root, "text_quotations_test.py"), encoding="utf-8").read())
for function in tree.body:
    if not isinstance(function, ast.FunctionDef) or not function.name.startswith("test"):
        continue
    names, count = {}, 0

    def text(node):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        return names.get(node.id) if isinstance(node, ast.Name) else None

    # In order: a test may reuse one variable for several messages.
    for statement in function.body:
        if isinstance(statement, ast.Assign) and isinstance(statement.targets[0], ast.Name) and isinstance(statement.value, ast.Constant) and isinstance(statement.value.value, str):
            names[statement.targets[0].id] = statement.value.value
            continue
        for node in ast.walk(statement):
            if not (isinstance(node, ast.Call) and getattr(node.func, "id", "") == "eq_" and len(node.args) == 2):
                continue
            for expected, actual in (node.args, node.args[::-1]):
                if isinstance(actual, ast.Call) and getattr(actual.func, "attr", "") == "extract_from_plain" and actual.args:
                    body, want = text(actual.args[0]), text(expected)
                    if body is not None and want is not None:
                        count += 1
                        cases.append({"name": f"{function.name}#{count}", "body": body, "expected": want})

replies = os.path.join(root, "fixtures", "standard_replies")
for name in sorted(os.listdir(replies)):
    if not name.endswith(".eml"):
        continue
    with open(os.path.join(replies, name), "rb") as handle:
        message = email.message_from_binary_file(handle)
    part = next(p for p in message.walk() if p.get_content_type() == "text/plain")
    body = part.get_payload(decode=True).decode(part.get_content_charset() or "utf-8", "replace")
    wanted = os.path.join(replies, name[:-4] + "_reply_text")
    expected = open(wanted, encoding="utf-8").read().strip() if os.path.exists(wanted) else "Hello"
    cases.append({"name": name, "body": body, "expected": expected})

json.dump(cases, sys.stdout, ensure_ascii=False)
