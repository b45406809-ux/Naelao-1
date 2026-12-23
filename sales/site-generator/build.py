#!/usr/bin/env python3
"""Build sample business sites into sales/site-samples/<slug>/ from sites.json.
Owner request 2026-12-23. Each page: sample-website notice, noindex, robots Disallow, sms booking form.
Run: python3 sales/site-generator/build.py"""
import json, html, pathlib, urllib.parse
ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT.parent / "site-samples"
E = html.escape
U = "https://images.unsplash.com/photo-{}?auto=format&fit=crop&w={}&q=80"

def stars(r): return "★★★★★"

def page(s):
    t = s["theme"]
    ph, phd = s["phone"], s["phone_display"]
    first = s["owner"]
    nav_links = '<a href="#services">Services</a><a href="#reviews">Reviews</a><a href="#book">Book</a>'
    strip = "".join(f'<div><b>{E(a)}</b><span>{E(b)}</span></div>' for a, b in s["strip"])
    svc = "".join(
        (f'<article class="s"><img src="{U.format(i,800)}" alt="{E(alt)}" loading="lazy"><div><h3>{E(h)}</h3><p>{E(p)}</p></div></article>'
         if i else f'<article class="s plain"><div><h3>{E(h)}</h3><p>{E(p)}</p></div></article>')
        for h, p, i, alt in s["services"])
    rv = []
    for n, (who, txt, job) in enumerate(s["reviews"]):
        cls = "r big" if n == 0 else "r"
        rv.append(f'<figure class="{cls}"><i>★★★★★</i><p>“{E(txt)}”</p><small><b>{E(who)}</b>{" · " + E(job) if job else ""}</small></figure>')
    opts = "".join(f"<option>{E(o)}</option>" for o in s["options"])
    extra = ""
    if s.get("whatsapp"):
        extra = f'<a class="btn b2" href="https://wa.me/{ph.lstrip("+")}" rel="noopener">Message on WhatsApp</a>'
    towns = "".join(f"<span>{E(x)}</span>" for x in s.get("towns", []))
    shape = "220px 220px 32px 32px" if t.get("arch") else "32px"
    q = s["story_quote"]
    return f"""<!DOCTYPE html>
<html lang="{s['lang']}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{E(s['name'])}</title>
<meta name="claude:search" content="{E(s['search'])}">
<meta name="robots" content="noindex, nofollow">
<meta name="description" content="{E(s['desc'])}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?{t['gf']}&display=swap" rel="stylesheet">
<style>
:root{{color-scheme:light;--bg:#fff;--ink:{t['ink']};--soft:{t['soft']};--a:{t['a']};--a2:{t['a2']};--tint:{t['tint']};--b:{t['b']};--bt:{t['bt']};--btext:{t['btext']};--deco:{t['deco']};--line:#ebe8ee}}
*{{box-sizing:border-box;min-width:0}}
html{{scroll-behavior:smooth;scroll-padding-top:76px}}
body{{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 {t['fb']},system-ui,sans-serif;overflow-x:clip}}
img{{max-width:100%;display:block}}
a{{color:inherit}}
h1,h2,h3{{font-family:{t['fh']},Georgia,serif;font-weight:{t['hw']};line-height:1.05;margin:0;letter-spacing:{t.get('ls','0')}}}
h1{{font-size:clamp(40px,5.8vw,72px);text-wrap:balance}}
h2{{font-size:clamp(32px,4vw,50px);text-wrap:balance}}
h3{{font-size:23px;line-height:1.15}}
p{{margin:0}}
.wrap{{max-width:1240px;margin:0 auto}}
.band{{padding-block:clamp(52px,7vw,108px);padding-inline:max(5vw,16px)}}
.note{{background:#1c1b22;color:#e4e1ec;font-size:13px;text-align:center;padding:8px 16px}}
.note b{{color:#fff}}
nav{{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.94);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}}
nav .wrap{{display:flex;align-items:center;gap:16px;padding:12px max(5vw,16px)}}
.logo{{display:flex;align-items:center;gap:10px;text-decoration:none;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:20px;line-height:1.05}}
.logo i{{flex:none;width:40px;height:40px;border-radius:12px;background:var(--a);color:#fff;display:grid;place-items:center;font:800 18px {t['fb']},sans-serif;font-style:normal}}
.logo small{{display:block;font:600 12.5px {t['fb']},sans-serif;color:var(--soft);margin-top:4px}}
.links{{display:flex;gap:24px;margin-left:auto;font-weight:600;font-size:15.5px}}
.links a{{text-decoration:none;color:var(--soft)}}.links a:hover{{color:var(--ink)}}
.btn{{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;padding:0 24px;border-radius:999px;font-weight:800;text-decoration:none;border:0;cursor:pointer;font-size:16px;font-family:inherit}}
.btn.a{{background:var(--a);color:{t['aon']}}}.btn.a:hover{{background:var(--a2)}}
.btn.b2{{background:var(--b);color:var(--btext)}}
.btn.soft{{background:#fff;color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink)}}
.btn:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{{outline:3px solid var(--b);outline-offset:2px}}
nav .btn{{min-height:44px;padding:0 18px;font-size:15px}}
.hero{{background:var(--tint);overflow:hidden}}
.hero .wrap{{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:clamp(24px,4vw,56px);padding:clamp(36px,5vw,72px) max(5vw,16px)}}
.hero p.lead{{font-size:clamp(18px,1.6vw,21px);color:var(--soft);margin:20px 0 30px;max-width:520px}}
.badge{{display:inline-flex;align-items:center;gap:10px;background:#fff;border-radius:999px;padding:8px 16px 8px 12px;font-weight:800;font-size:15px;margin-bottom:22px;box-shadow:0 8px 24px -14px rgba(0,0,0,.35)}}
.badge i{{color:#f5a300;font-style:normal;letter-spacing:2px}}
.cta{{display:flex;flex-wrap:wrap;gap:12px}}
.pic{{position:relative;z-index:0}}
.pic img.main{{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:{shape};box-shadow:0 30px 60px -30px rgba(0,0,0,.45)}}
.pic .chip{{position:absolute;left:-14px;bottom:36px;background:#fff;border-radius:20px;padding:14px 18px;max-width:260px;box-shadow:0 16px 40px -18px rgba(0,0,0,.4);font-size:15px;line-height:1.4}}
.pic .chip b{{display:block;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:19px;margin-bottom:4px}}
.pic .deco{{position:absolute;right:-30px;top:-30px;width:150px;height:150px;border-radius:50%;background:var(--deco);z-index:-1}}
.strip{{background:var(--b);color:var(--btext)}}
.strip .wrap{{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px;padding:26px max(5vw,16px)}}
.strip b{{display:block;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:28px;line-height:1.1}}
.strip span{{font-size:15px;opacity:.8}}
.head{{display:flex;justify-content:space-between;align-items:end;gap:24px;flex-wrap:wrap;margin-bottom:38px}}
.head p{{color:var(--soft);max-width:46ch}}
.svc{{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}}
.s{{border-radius:28px;overflow:hidden;background:{t['c'][0]};display:flex;flex-direction:column}}
.s img{{aspect-ratio:1/1;object-fit:cover;width:100%}}
.s div{{padding:20px 22px 26px}}
.s p{{color:var(--soft);margin-top:8px;font-size:15.5px}}
.s:nth-child(2){{background:{t['c'][1]}}}.s:nth-child(3){{background:{t['c'][2]}}}.s:nth-child(4){{background:{t['c'][3]}}}
.s.plain{{background:var(--a)!important;color:{t['aon']};justify-content:end;min-height:260px}}.s.plain p{{color:inherit;opacity:.85}}
.story{{background:{t['dark']};color:#fff}}
.story .wrap{{display:grid;grid-template-columns:.95fr 1.05fr;gap:clamp(28px,5vw,72px);align-items:center}}
.story img{{border-radius:32px;aspect-ratio:5/4;object-fit:cover;width:100%}}
.story p{{color:rgba(255,255,255,.8);font-size:18px;margin-top:18px}}
.story blockquote{{margin:28px 0 0;padding:22px 24px;border-radius:22px;background:rgba(255,255,255,.08);font-size:17px;line-height:1.5}}
.story blockquote small{{display:block;margin-top:10px;color:rgba(255,255,255,.65);font-weight:600}}
.towns{{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}}
.towns span{{background:rgba(255,255,255,.12);border-radius:999px;padding:8px 15px;font-weight:600;font-size:15px}}
.rv{{columns:3 300px;column-gap:18px}}
.r{{break-inside:avoid;margin:0 0 18px;border-radius:26px;padding:26px;background:#fff;border:1px solid var(--line)}}
.r i{{color:#f5a300;font-style:normal;letter-spacing:2px}}
.r p{{margin-top:10px;font-size:17px;line-height:1.55}}
.r small{{display:block;margin-top:14px;color:var(--soft);font-size:14.5px}}
.r small b{{color:var(--ink)}}
.r.big{{background:var(--a);color:{t['aon']};border:0}}
.r.big p{{font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:clamp(21px,2.2vw,26px);line-height:1.25}}
.r.big small,.r.big small b{{color:inherit;opacity:.85}}.r.big i{{color:inherit}}
.reviews{{background:#faf9fb}}
.book{{background:var(--bt)}}
.bookgrid{{display:grid;grid-template-columns:.9fr 1.1fr;gap:clamp(28px,5vw,72px);align-items:start}}
.bookgrid>div>p{{color:var(--soft);margin-top:16px;font-size:18px}}
.phone{{display:block;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:clamp(32px,4vw,46px);text-decoration:none;margin:26px 0 18px;color:var(--ink)}}
.where{{margin-top:22px;padding:18px 20px;background:#fff;border-radius:20px;font-size:15.5px;color:var(--soft)}}
.where b{{color:var(--ink)}}
form{{background:#fff;border-radius:28px;padding:clamp(22px,3vw,34px);display:grid;gap:14px;box-shadow:0 22px 50px -32px rgba(0,0,0,.4)}}
label{{font-weight:800;font-size:14.5px;display:grid;gap:6px}}
input,select,textarea{{font:16px {t['fb']},sans-serif;padding:13px 14px;border:1px solid #cfd5dc;border-radius:14px;background:#fff;color:var(--ink);width:100%}}
textarea{{min-height:90px;resize:vertical}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:14px}}
form small{{color:var(--soft);font-size:13px}}
footer{{background:{t['dark']};color:rgba(255,255,255,.75);font-size:14.5px}}
footer .wrap{{display:flex;flex-wrap:wrap;gap:18px 40px;justify-content:space-between;padding:36px max(5vw,16px)}}
footer b{{color:#fff}}
.bar{{display:none}}
@media(max-width:960px){{.links{{display:none}}.svc{{grid-template-columns:1fr 1fr}}.strip .wrap{{grid-template-columns:1fr 1fr}}.story .wrap,.bookgrid{{grid-template-columns:1fr}}}}
@media(max-width:700px){{.hero .wrap{{grid-template-columns:1fr}}.pic{{max-width:440px}}.pic .chip{{left:10px}}.pic .deco{{right:-10px;width:110px;height:110px}}}}
@media(max-width:600px){{.svc{{grid-template-columns:1fr}}.two{{grid-template-columns:1fr}}nav .btn{{display:none}}
.bar{{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:6;gap:8px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid var(--line)}}.bar .btn{{flex:1;min-height:50px}}body{{padding-bottom:76px}}}}
@media(prefers-reduced-motion:reduce){{html{{scroll-behavior:auto}}}}
</style>
</head>
<body>
<div class="note"><b>Sample website</b> made for {E(s['name'])} from its public Google listing. It isn't the official site yet.</div>
<nav><div class="wrap">
  <a class="logo" href="#top" aria-label="{E(s['name'])}, home"><i aria-hidden="true">{E(s['mono'])}</i><span>{E(s['logo'])}<small>{E(s['logo_sub'])}</small></span></a>
  <div class="links">{nav_links}</div>
  <a class="btn a" href="tel:{ph}">Call {E(phd)}</a>
</div></nav>
<header class="hero" id="top"><div class="wrap">
  <div>
    <div class="badge"><i>★★★★★</i> {E(s['badge'])}</div>
    <h1>{E(s['h1'])}</h1>
    <p class="lead">{E(s['lead'])}</p>
    <div class="cta"><a class="btn a" href="#book">{E(s['cta'])}</a><a class="btn soft" href="tel:{ph}">Call {E(first)}</a></div>
  </div>
  <div class="pic">
    <span class="deco" aria-hidden="true"></span>
    <img class="main" src="{U.format(s['hero'][0],1100)}" alt="{E(s['hero'][1])}" fetchpriority="high">
    <div class="chip"><b>“{E(s['chip'][0])}”</b>{E(s['chip'][1])}</div>
  </div>
</div></header>
<section class="strip"><div class="wrap">{strip}</div></section>
<section class="band" id="services"><div class="wrap">
  <div class="head"><h2>{E(s['svc_h'])}</h2><p>{E(s['svc_p'])}</p></div>
  <div class="svc">{svc}</div>
</div></section>
<section class="band story"><div class="wrap">
  <img src="{U.format(s['story_img'][0],1200)}" alt="{E(s['story_img'][1])}" loading="lazy">
  <div>
    <h2>{E(s['story_h'])}</h2>
    <p>{E(s['story_p'])}</p>
    {f'<div class="towns">{towns}</div>' if towns else ''}
    <blockquote>“{E(q[0])}”<small>{E(q[1])}, Google review</small></blockquote>
  </div>
</div></section>
<section class="band reviews" id="reviews"><div class="wrap">
  <div class="head"><h2>{E(s['rv_h'])}</h2><p>{E(s['rv_p'])}</p></div>
  <div class="rv">{''.join(rv)}</div>
</div></section>
<section class="band book" id="book"><div class="wrap bookgrid">
  <div>
    <h2>{E(s['book_h'])}</h2>
    <p>{E(s['book_p'])}</p>
    <a class="phone" href="tel:{ph}">{E(phd)}</a>
    {extra}
    <div class="where"><b>Where:</b> {E(s['where'])}</div>
  </div>
  <form id="f">
    <div class="two">
      <label for="nm">Your name<input id="nm" autocomplete="name" required></label>
      <label for="x1">{E(s['field1'][0])}<input id="x1" placeholder="{E(s['field1'][1])}" required></label>
    </div>
    <label for="sv">What do you need?<select id="sv">{opts}</select></label>
    <label for="ms">Anything {E(first)} should know?<textarea id="ms" placeholder="{E(s['msg_ph'])}"></textarea></label>
    <button class="btn a" type="submit">Text this to {E(first)}</button>
    <small>Opens your phone's messages app with the details filled in. Nothing is sent until you press send.</small>
  </form>
</div></section>
<footer><div class="wrap">
  <div><b>{E(s['name'])}</b><br>{E(s['foot_place'])} · <a href="tel:{ph}">{E(phd)}</a></div>
  <div>Reviews quoted from the public Google listing. Photos are stock images until {E(first)}'s own photos go in.</div>
</div></footer>
<div class="bar"><a class="btn a" href="#book">{E(s['cta'])}</a><a class="btn soft" href="tel:{ph}">Call</a></div>
<script>{{
const f=document.getElementById('f');
f.addEventListener('submit',e=>{{e.preventDefault();
const v=id=>document.getElementById(id).value.trim();
const body={json.dumps(s['sms'])}.replace('{{name}}',v('nm')).replace('{{x1}}',v('x1')).replace('{{sv}}',v('sv'))+(v('ms')?' '+v('ms'):'');
location.href='sms:{ph}?&body='+encodeURIComponent(body);}});
}}</script>
</body>
</html>
"""

def main():
    data = json.loads((ROOT / "sites.json").read_text())
    themes = data["themes"]
    for s in data["sites"]:
        s["theme"] = themes[s["theme"]]
        d = OUT / s["slug"]; d.mkdir(parents=True, exist_ok=True)
        (d / "index.html").write_text(page(s))
        (d / "robots.txt").write_text("User-agent: *\nDisallow: /\n")
        print("built", d)
main()
