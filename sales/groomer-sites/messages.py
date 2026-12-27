#!/usr/bin/env python3
"""Draft WhatsApp messages and the outreach sheet for the groomer sample sites (owner request 2026-12-27).
Writes groomer-outreach.csv and .xlsx to the folder given as argv[1]. Nothing is sent from here."""
import csv, sys, urllib.parse, pathlib
from groomers import G
from build import local

OUTDIR = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".")
CHECKOUT = "https://whop.com/naelao-6f94/website-for-your-business-2b/"
ISSUE = {
    "none": "your listing doesn't have a website yet, only a phone number",
    "fb": "your listing sends people to your Facebook page rather than a website of your own",
    "ig": "your listing sends people to Instagram rather than a website of your own",
    "dir": "the website on your listing goes to a directory page rather than a site of your own",
}
LINKWORD = {"none": "No website", "fb": "Facebook page only", "ig": "Instagram only", "dir": "Directory page only"}

def url(slug): return f"https://{slug}.naelao-groomers.pages.dev"
def fallback(slug): return f"https://naelao-groomers.pages.dev/{slug}/"

def msgs(g):
    slug, name, logo, owner, country, city, area, rating, reviews, phone, link, kind, points, hook = g
    hi = f"Hi {owner}" if owner else "Hi there"
    great = float(rating) >= 4.8
    if hook[0].isdigit() and ("review" in hook or "star" in hook):
        praise = f"{rating} stars from {reviews} reviews is a brilliant record."
    elif hook[0].isdigit():
        praise = f"{rating} stars from {reviews} reviews is brilliant, and {hook} really shows."
    elif great:
        praise = f"{rating} stars from {reviews} reviews is brilliant, and owners clearly love {hook}."
    else:
        praise = f"Owners clearly love {hook}."
    m1 = (f"{hi}, I'm Phillip. I came across {name} on Google. {praise} "
          f"I noticed {ISSUE[link]}. So I built you a free sample website from your reviews, to show how one could look. "
          f"Mind if I send you the link?")
    who = owner or "you"
    m2 = (f"Here it is: {url(slug)}\n"
          f"It uses your Google rating and what owners say about {'you' if True else who}, with a WhatsApp booking button. "
          f"The photos are stock until yours go in.\n"
          f"If you'd like it, it's yours for US$249 one-off: your own photos, services and prices, two rounds of changes, "
          f"and connected to a web address you own. If not, no problem at all.")
    m3 = (f"Brilliant. Here's the checkout, pick \"Your website\": {CHECKOUT}\n"
          f"Once that's done, send me your photos, services and prices and I'll have it live within 48 hours.")
    fu = (f"{hi.replace('Hi there', 'Hi')}, Phillip again. Happy to send the sample site I made for {name} if you'd like to see it. "
          f"If not, no worries and I won't message again.")
    return m1, m2, m3, fu

def wa(phone, text): return f"https://wa.me/{phone.lstrip('+')}?text={urllib.parse.quote(text)}"

rows = []
for n, g in enumerate(G, 1):
    m1, m2, m3, fu = msgs(g)
    slug, name, logo, owner, country, city, area, rating, reviews, phone, link, kind, points, hook = g
    rows.append({
        "#": n, "Business": name, "Owner": owner, "Country": country, "City": city, "Area": area,
        "Type": {"mobile": "Mobile", "home": "Home studio", "salon": "Salon"}[kind],
        "Google rating": float(rating), "Google reviews": reviews, "WhatsApp number": local(phone), "Number (intl)": phone,
        "Website on listing": LINKWORD[link], "Sample site": url(slug), "Backup address": fallback(slug),
        "1. First message": m1, "Tap to send message 1": wa(phone, m1),
        "2. After they say yes": m2, "3. If they want it": m3, "Follow-up (3 days, no reply)": fu,
        "Status": "Not sent",
    })

OUTDIR.mkdir(parents=True, exist_ok=True)
with open(OUTDIR / "groomer-outreach-2026-12-27.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)

from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, PatternFill
from openpyxl.utils import get_column_letter
wb = Workbook(); ws = wb.active; ws.title = "Groomers"
cols = list(rows[0]); ws.append(cols)
for r in rows: ws.append([r[c] for c in cols])
widths = {"#": 4, "Business": 30, "Owner": 10, "Country": 11, "City": 13, "Area": 26, "Type": 11, "Google rating": 8, "Google reviews": 8,
          "WhatsApp number": 15, "Number (intl)": 15, "Website on listing": 16, "Sample site": 44, "Backup address": 44,
          "1. First message": 70, "Tap to send message 1": 30, "2. After they say yes": 70, "3. If they want it": 50,
          "Follow-up (3 days, no reply)": 50, "Status": 10}
for i, c in enumerate(cols, 1):
    ws.column_dimensions[get_column_letter(i)].width = widths[c]
    ws.cell(1, i).font = Font(bold=True, color="FFFFFF"); ws.cell(1, i).fill = PatternFill("solid", fgColor="2A1F3D")
    ws.cell(1, i).alignment = Alignment(wrap_text=True, vertical="top")
for row in ws.iter_rows(min_row=2):
    for cell in row: cell.alignment = Alignment(wrap_text=True, vertical="top")
for r in range(2, len(rows) + 2):
    for c in ("Sample site", "Backup address", "Tap to send message 1"):
        cell = ws.cell(r, cols.index(c) + 1)
        cell.hyperlink = cell.value
        if c == "Tap to send message 1": cell.value = "Open in WhatsApp"
        cell.font = Font(color="1155CC", underline="single")
ws.freeze_panes = "C2"; ws.auto_filter.ref = ws.dimensions
nt = wb.create_sheet("How to send")
for line in [
    "How to send (nothing has been sent)",
    "1. Tap 'Open in WhatsApp' on a row. WhatsApp opens with message 1 typed. Check it, then press send.",
    "2. Only after they reply yes, send message 2 with their sample site link.",
    "3. If they want it, send message 3 with the Whop checkout. Pick 'Your website' (US$249).",
    "4. No reply after 3 days: send the follow-up once, then stop.",
    "5. Send about 10 to 15 a day. Many first messages from a new number in one go can get a WhatsApp account restricted.",
    "6. If anyone asks you to stop, mark the row and don't message again.",
    "Source: public Google Maps listings, read 27 Dec 2026. Review points on each site are summaries, not quotes.",
]: nt.append([line])
nt.column_dimensions["A"].width = 110
wb.save(OUTDIR / "groomer-outreach-2026-12-27.xlsx")
print("rows", len(rows))
