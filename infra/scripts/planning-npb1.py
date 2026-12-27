#!/usr/bin/env python3
"""NPB-1 (master spec D07): owner-style multi-step tasks with deterministic checkers.

Ten kinds of task, three sets of figures each. A reply passes when every asked-for line is right.

  planning-npb1.py check            test the checkers against right and wrong replies (no model, no spend)
  planning-npb1.py run N OUT.jsonl  run the first N tasks not already in OUT, on a deployed Naelao

`run` needs NAELAO_API, NAELAO_SPACE_ID, NAELAO_SESSION_FILE (JSON with session_token and end_user_id),
OPENROUTER_API_KEY (read only for spend) and NPB1_MAX_USD (stop once the key has spent this much).
"""
import json, os, re, sys, time, urllib.error, urllib.request, uuid

SHOPS = [("North", "Harbour", "Station"), ("Mill Lane", "Old Town", "Riverside"), ("Kiosk", "Market", "Arcade")]
SALES = [((420, 515, 390), (610, 580, 655), (300, 345, 410)), ((1200, 1100, 1350), (900, 1150, 1000), (1400, 1450, 1500)),
         ((75, 90, 60), (120, 80, 95), (55, 65, 70))]


def task(kind, variant):
    """Returns (prompt, {KEY: expected})."""
    v, names = variant, SHOPS[variant]
    if kind == "shop-totals":
        rows = SALES[v]
        totals = [sum(r) for r in rows]
        text = "; ".join(f"{n}: {', '.join(map(str, r))}" for n, r in zip(names, rows))
        return (f"Weekly takings for three weeks. {text}. Work out each shop's total and the overall total, pick the "
                "best shop, and draft one sentence of praise for it.",
                {"TOTAL": str(sum(totals)), "BEST": names[totals.index(max(totals))]})
    if kind == "invoices":
        amounts = [(240, 1310, 95, 780, 410), (60, 75, 2200, 340, 515), (990, 120, 455, 875, 30)][v]
        days = [(12, 45, 3, 61, 29), (90, 8, 31, 14, 33), (5, 70, 30, 46, 120)][v]
        rows = "; ".join(f"INV-{i + 1}: {a} due {d} days ago" for i, (a, d) in enumerate(zip(amounts, days)))
        late = [(a, i) for i, (a, d) in enumerate(zip(amounts, days)) if d > 30]
        return (f"Unpaid invoices. {rows}. Find those more than 30 days overdue, add them up, name the largest of "
                "them, and draft a polite reminder for it.",
                {"COUNT": str(len(late)), "TOTAL": str(sum(a for a, _ in late)), "LARGEST": f"INV-{max(late)[1] + 1}"})
    if kind == "stock":
        items = [("flour", "sugar", "butter", "eggs"), ("cups", "lids", "straws", "napkins"), ("shampoo", "towels", "foil", "gloves")][v]
        have = [(4, 12, 2, 30), (500, 120, 900, 80), (6, 40, 15, 3)][v]
        need = [(10, 8, 6, 24), (400, 400, 500, 300), (12, 30, 20, 10)][v]
        short = [(n - h, name) for name, h, n in zip(items, have, need) if n > h]
        rows = "; ".join(f"{name}: have {h}, need {n}" for name, h, n in zip(items, have, need))
        return (f"Stock count. {rows}. Make the order list of what is short and by how much, and draft a note to the "
                "supplier.", {"ITEMS_SHORT": str(len(short)), "UNITS": str(sum(s for s, _ in short)), "MOST": max(short)[1]})
    if kind == "rota":
        people = [("Ana", "Ben", "Cleo"), ("Dev", "Eli", "Fay"), ("Gus", "Hana", "Ivo")][v]
        hours = [(32, 41, 18), (45, 22, 38), (27, 27, 44)][v]
        rate = [(12, 14, 11), (15, 13, 16), (10, 18, 12)][v]
        rows = "; ".join(f"{p}: {h} hours at {r} an hour" for p, h, r in zip(people, hours, rate))
        pay = [min(h, 40) * r + max(h - 40, 0) * r * 1.5 for h, r in zip(hours, rate)]
        return (f"Staff hours this week. {rows}. Hours over 40 are paid at one and a half times. Work out each "
                "person's pay and the total, and say who worked overtime.",
                {"TOTAL": f"{sum(pay):g}", "OVERTIME": people[[h > 40 for h in hours].index(True)]})
    if kind == "quote":
        heads, price, discount, deposit = [(80, 18, 10, 25), (150, 12, 5, 30), (60, 25, 20, 50)][v]
        net = heads * price * (100 - discount) // 100
        return (f"Catering enquiry: {heads} guests at {price} a head, {discount}% off the food, {deposit}% deposit. "
                "Work out the price, the deposit and the balance, then draft the quote message.",
                {"PRICE": str(net), "DEPOSIT": str(net * deposit // 100), "BALANCE": str(net - net * deposit // 100)})
    if kind == "bookings":
        slots = [(("09:00", "Kim"), ("10:30", "Lee"), ("10:30", "Max"), ("14:00", "Noa")),
                 (("11:00", "Ola"), ("12:00", "Pia"), ("15:00", "Rui"), ("15:00", "Sam")),
                 (("08:30", "Tao"), ("08:30", "Uma"), ("13:00", "Vic"), ("16:30", "Wen"))][v]
        rows = "; ".join(f"{t} {n}" for t, n in slots)
        times = [t for t, _ in slots]
        clash = next(t for t in times if times.count(t) > 1)
        return (f"Tomorrow's appointments, one chair: {rows}. Find the double booking, keep whoever is listed first, "
                "and draft the message asking the other to move.",
                {"CLASH": clash, "MOVE": [n for t, n in slots if t == clash][1]})
    if kind == "margins":
        items = [("soup", "salad", "pasta"), ("mug", "tote", "poster"), ("cut", "colour", "blow-dry")][v]
        cost, price = [((2, 3, 4), (7, 8, 14)), ((4, 6, 1), (12, 15, 9)), ((8, 30, 5), (25, 80, 28))][v]
        margin = [p - c for c, p in zip(cost, price)]
        rows = "; ".join(f"{n}: costs {c}, sells for {p}" for n, c, p in zip(items, cost, price))
        return (f"{rows}. Work out the profit on each, which earns most per sale, and the profit if we sell 20 of "
                "each. Suggest one thing to promote.",
                {"BEST": items[margin.index(max(margin))], "PROFIT": str(20 * sum(margin))})
    if kind == "feedback":
        scores = [(5, 4, 2, 5, 1, 4), (3, 3, 5, 2, 2, 4), (5, 2, 4, 5, 3, 5)][v]
        rows = "; ".join(f"review {i + 1}: {s} stars" for i, s in enumerate(scores))
        return (f"New reviews: {rows}. Count the unhappy ones (2 stars or fewer), work out the average to one "
                "decimal, and draft a reply for the unhappy customers.",
                {"UNHAPPY": str(sum(s <= 2 for s in scores)), "AVERAGE": f"{sum(scores) / len(scores):.1f}"})
    if kind == "budget":
        cash, rent, wages, stock = [(5000, 1200, 2600, 900), (8000, 2500, 4100, 1700), (3000, 800, 1500, 950)][v]
        left = cash - rent - wages - stock
        return (f"We have {cash}. Rent is {rent}, wages {wages}, stock {stock}. Work out what is left, whether it "
                "covers a 400 repair, and write two lines to my partner about it.",
                {"LEFT": str(left), "COVERS": "yes" if left >= 400 else "no"})
    if kind == "schedule":
        jobs = [(("design", 3, ""), ("print", 2, "design"), ("post", 1, "print"), ("email", 2, "design")),
                (("measure", 1, ""), ("order", 4, "measure"), ("fit", 2, "order"), ("invoice", 1, "fit")),
                (("cook", 5, ""), ("label", 1, "cook"), ("pack", 2, "label"), ("menu", 3, ""))][v]
        ends = {}
        for name, days, after in jobs:
            ends[name] = ends.get(after, 0) + days
        rows = "; ".join(f"{n} takes {d} days" + (f" and starts after {a}" if a else "") for n, d, a in jobs)
        return (f"Plan this: {rows}. Independent steps can run at the same time. Say how many days it takes in all "
                "and which step finishes last, then list the order.",
                {"DAYS": str(max(ends.values())), "LAST": max(ends, key=ends.get)})
    raise ValueError(kind)


# What each asked-for line holds, so a right answer is not failed for giving another kind of value.
HINTS = {"BEST": "the name", "LARGEST": "the invoice number, like INV-1", "MOST": "the item name", "OVERTIME": "the person's name",
         "MOVE": "the person's name", "CLASH": "the time", "COVERS": "yes or no", "LAST": "the step name"}


KINDS = ["shop-totals", "invoices", "stock", "rota", "quote", "bookings", "margins", "feedback", "budget", "schedule"]


def tasks():
    """Thirty tasks, every kind once before any kind repeats, so a partial run is still spread out."""
    out = []
    for variant in range(3):
        for kind in KINDS:
            prompt, expected = task(kind, variant)
            ask = " End your reply with exactly these lines, one value each: " + ", ".join(f"{k}: <{HINTS.get(k, 'number')}>" for k in expected) + "."
            out.append({"id": f"{kind}-{variant + 1}", "prompt": prompt + ask, "expected": expected})
    return out


def normal(value):
    """Case, currency signs, separators and closing punctuation do not matter; 1606.50 is 1606.5."""
    text = re.sub(r"[\s$£€,*`_.]+$|^[\s$£€*`_]+|(?<=\d),(?=\d{3})", "", value.strip()).casefold()
    return f"{float(text):g}" if re.fullmatch(r"-?\d+(\.\d+)?", text) else text


def passes(reply, expected):
    """Every expected KEY must appear on its own line; the last one counts."""
    for key, want in expected.items():
        # A value ends at the line's end or at the next asked-for key on the same line.
        others = "|".join(expected)
        found = re.findall(rf"(?<![\w]){key}\**\s*:\**\s*(.+?)\s*(?=$|[,;|]?\s*\**(?:{others})\**\s*:)", reply, re.M | re.I)
        if not found or normal(found[-1]) != normal(want):
            return False
    return True


def check():
    rows = tasks()
    assert len(rows) == 30 and len({r["id"] for r in rows}) == 30
    assert len({r["prompt"] for r in rows}) == 30
    for row in rows:
        right = "Done.\n" + "\n".join(f"{k}: {v}" for k, v in row["expected"].items())
        styled = "\n".join(f"**{k}:** {v}." for k, v in row["expected"].items())
        first = next(iter(row["expected"]))
        assert passes(right, row["expected"]), row["id"]
        assert passes(styled, row["expected"]), row["id"]
        assert not passes(right + f"\n{first}: wrong", row["expected"]), row["id"]
        assert not passes("I could not work it out.", row["expected"]), row["id"]
    assert passes("TOTAL: £1,163, OVERTIME: Ben.", {"TOTAL": "1163", "OVERTIME": "Ben"})
    assert passes("TOTAL: £1,606.50", {"TOTAL": "1606.5"}) and not passes("TOTAL: 1606", {"TOTAL": "1606.5"})
    assert dict(task("rota", 1)[1])["TOTAL"] == "1606.5"
    assert passes("TOTAL: $1,250", {"TOTAL": "1250"}) and not passes("TOTAL: 12.5", {"TOTAL": "125"})
    print("30 tasks, checkers ok")


def run(limit, path):
    api, space = os.environ["NAELAO_API"], os.environ["NAELAO_SPACE_ID"]
    with open(os.environ["NAELAO_SESSION_FILE"]) as handle:
        session = json.load(handle)
    cap = float(os.environ["NPB1_MAX_USD"])
    head = {"content-type": "application/json", "user-agent": "qa-check/1.0",
            "authorization": "Bearer " + session["session_token"], "x-naelao-end-user-id": session["end_user_id"]}

    def call(method, url, body=None, headers=head):
        request = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                return response.status, json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode()[:200]

    def spent():
        _, body = call("GET", "https://openrouter.ai/api/v1/key", headers={"authorization": "Bearer " + os.environ["OPENROUTER_API_KEY"]})
        return body["data"]["usage"]

    base, start = f"{api}/v1/spaces/{space}", spent()
    done = set()
    if os.path.exists(path):
        with open(path) as handle:
            done = {json.loads(line)["id"] for line in handle}
    for row in [r for r in tasks() if r["id"] not in done][:limit]:
        began = time.time()
        _, thread = call("POST", base + "/threads", {"title": "planning check"})
        thread = thread.get("data") or thread
        _, chat = call("POST", base + "/sessions", {"thread_id": thread["id"]})
        url = f"{base}/sessions/{chat['id']}"
        call("POST", url + "/messages", {"role": "user", "content": row["prompt"], "client_message_id": str(uuid.uuid4())})
        status, started = call("POST", url + "/agent/run", {"session_id": chat["id"], "goal": row["prompt"]})
        state, reply, tokens = f"run {status}", "", 0
        if status == 202:
            for _ in range(72):
                time.sleep(5)
                _, info = call("GET", f"{url}/agent/runs/{started['run_id']}")
                state = info.get("status") if isinstance(info, dict) else state
                if state not in ("running", "queued", "pending"):
                    break
            _, trace = call("GET", f"{url}/agent/runs/{started['run_id']}/trace")
            tokens = sum((s.get("input_tokens") or 0) + (s.get("output_tokens") or 0) for s in trace.get("trace", [])) if isinstance(trace, dict) else 0
            _, messages = call("GET", url + "/messages")
            items = messages if isinstance(messages, list) else messages.get("data") or messages.get("messages") or []
            reply = "\n".join(m.get("content") or "" for m in items if m.get("role") == "assistant")
        out = {"id": row["id"], "status": state, "passed": passes(reply, row["expected"]), "tokens": tokens,
               "seconds": round(time.time() - began)}
        with open(path, "a") as handle:
            handle.write(json.dumps({**out, "reply": reply[-800:]}) + "\n")
        used = spent() - start
        print(json.dumps(out), "spent", round(used, 3), flush=True)
        if used >= cap or not tokens:
            print("stopping: " + ("budget reached" if used >= cap else "no model call was made"))
            break


if __name__ == "__main__":
    if sys.argv[1:2] == ["check"]:
        check()
    elif sys.argv[1:2] == ["run"] and len(sys.argv) == 4:
        run(int(sys.argv[2]), sys.argv[3])
    else:
        sys.exit(__doc__)
