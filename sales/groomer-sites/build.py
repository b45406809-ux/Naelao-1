#!/usr/bin/env python3
"""Build one sample website per dog groomer in groomers.py into sales/groomer-sites/sites/<slug>/.
Owner request 2026-12-27 (WhatsApp demo outreach). Every page carries a "sample website" notice,
noindex and a robots.txt Disallow until the business takes it on. Review points are paraphrased
themes from the public Google listing, shown as a summary, never as quotes.
Run: python3 sales/groomer-sites/build.py"""
import html, json, pathlib, urllib.parse
from groomers import G

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / "sites"
E = html.escape
U = "https://images.unsplash.com/photo-{}?auto=format&fit=crop&w={}&q=80"

# Dog photos already used on the Dec 23 sample sites (checked live then).
PHOTOS = [
    ("1782022491533-267c13b410bf", "Two happy dogs sitting in front of yellow flowers"),
    ("1625277743460-43716b93507a", "A black poodle on a yellow lead"),
    ("1760750258977-c73e1b7f39fb", "Two happy dogs wearing bandanas and jumpers"),
    ("1597603413826-cd1c06b05222", "A small brown long-coated dog"),
    ("1588943211346-0908a1fb0b01", "A long-coated dog lying on green grass"),
    ("1534361960057-19889db9621e", "A white puppy running on grass"),
    ("1675430426271-d74b542f21e4", "A woman holding a small white dog in a blanket"),
    ("1560807707-8cc77767d783", "A long-coated white and brown puppy"),
    ("1709777571247-39ad71a2d86e", "A small white dog on a pink background"),
    ("1583511655826-05700d52f4d9", "A small dog in banana-print pyjamas"),
    ("1561037404-61cd46aa615b", "A black and white short-coated dog"),
    ("1597595735781-6a57fb8e3e3d", "A brown and white dog looking up"),
    ("1510771463146-e89e6e86560e", "A dog holding a flower in its mouth"),
    ("1537151608828-ea2b11777ee8", "A short-coated brown and white puppy"),
    ("1560743641-3914f2c45636", "A corgi next to a brown dog"),
    ("1548199973-03cce0bbc87b", "Two dogs running down a dirt road"),
]

THEMES = [
    dict(fh='"Young Serif"', fb='"Nunito Sans"', hw=400, gf="family=Young+Serif&family=Nunito+Sans:opsz,wght@6..12,400;6..12,700;6..12,800",
         ink="#2a1f3d", soft="#5f5672", a="#7c5cff", a2="#6646f0", tint="#f1ecff", b="#ff8a5c", deco="#ffd166"),
    dict(fh='"Fredoka"', fb='"Nunito Sans"', hw=600, gf="family=Fredoka:wght@600&family=Nunito+Sans:opsz,wght@6..12,400;6..12,700;6..12,800",
         ink="#1f2a1f", soft="#56604f", a="#2b7a4b", a2="#21613b", tint="#f1f7ea", b="#f2b134", deco="#f2b134"),
    dict(fh='"Fredoka"', fb='"Nunito Sans"', hw=600, gf="family=Fredoka:wght@600&family=Nunito+Sans:opsz,wght@6..12,400;6..12,700;6..12,800",
         ink="#1b1b3a", soft="#55557a", a="#ef4b4b", a2="#d63a3a", tint="#fff0ef", b="#2546f0", deco="#ffd166"),
    dict(fh='"DM Serif Display"', fb='"Inter"', hw=400, gf="family=DM+Serif+Display&family=Inter:wght@400;600;800",
         ink="#13293d", soft="#4a5d6e", a="#0e7c86", a2="#0a636b", tint="#e6f5f4", b="#f4a261", deco="#f4a261"),
    dict(fh='"Outfit"', fb='"Inter"', hw=700, gf="family=Outfit:wght@600;700&family=Inter:wght@400;600;800",
         ink="#2b1d14", soft="#6a5446", a="#c2571a", a2="#a54813", tint="#fdf0e6", b="#2f6f5e", deco="#ffcf70"),
    dict(fh='"Playfair Display"', fb='"Inter"', hw=700, gf="family=Playfair+Display:wght@700&family=Inter:wght@400;600;800",
         ink="#2d1b2e", soft="#66506a", a="#c2407a", a2="#a63266", tint="#fcedf4", b="#3d5a80", deco="#ffd6a5"),
]

LANG = {"UK": "en-GB", "Ireland": "en-IE", "Australia": "en-AU", "New Zealand": "en-NZ"}


def local(phone):
    if phone.startswith("+44"):
        d = "0" + phone[3:]
        return f"{d[:5]} {d[5:]}"
    if phone.startswith("+61"):
        d = "0" + phone[3:]
        return f"{d[:4]} {d[4:7]} {d[7:]}"
    if phone.startswith("+353"):
        d = "0" + phone[4:]
        return f"{d[:3]} {d[3:6]} {d[6:]}"
    if phone.startswith("+64"):
        d = "0" + phone[3:]
        return f"{d[:3]} {d[3:6]} {d[6:]}"
    return phone


def page(i, g):
    slug, name, logo, owner, country, city, area, rating, reviews, phone, link, kind, points, hook = g
    t = THEMES[i % len(THEMES)]
    who = owner or logo
    phd = local(phone)
    wa = phone.lstrip("+")
    mono = "".join(w[0] for w in logo.replace("&", "").replace("'s", "").split()[:2]).upper()
    pics = [PHOTOS[(i * 3 + k) % len(PHOTOS)] for k in range(6)]
    if kind == "mobile":
        h1 = f"Dog grooming that comes to your door."
        lead = f"{who} grooms your dog at home across {area}, so there's no car trip and no busy salon. {points[1]}."
        place = f"{who} comes to you across {area}."
    elif kind == "home":
        h1 = f"Calm, one-to-one dog grooming in {city}."
        lead = f"A quiet home studio in {area} where your dog gets full attention from start to finish. {points[1] if not points[1].startswith('Every') else points[0]}."
        place = f"Home studio in {area}. Exact address sent when you book."
    else:
        h1 = f"Dog grooming in {city}, done with care."
        lead = f"{points[0]}. {points[1]}."
        place = f"{area}."
    badge = f"{rating} from {'all ' if rating == '5.0' else ''}{reviews} Google reviews"
    strip = [
        (f"{rating} ★", f"{reviews} Google reviews"),
        ("Local", area),
        ("One-to-one" if kind != "mobile" else "At home", "Your dog's own pace" if kind != "mobile" else "No car trip for your dog"),
        ("Gentle", "Nervous dogs welcome"),
    ]
    services = [
        ("Full groom", "Bath, dry, cut and style to suit your dog's coat and your lifestyle."),
        ("Bath and blow dry", "A proper wash and dry, brushed through so they feel lighter."),
        ("Nails and ears", "Nails trimmed and ears cleaned, on their own or with a groom."),
        ("Puppy's first groom", "A short, gentle visit so your puppy learns grooming is nothing to fear."),
    ]
    svc = "".join(
        f'<article class="s"><img src="{U.format(pics[k+2][0], 700)}" alt="{E(pics[k+2][1])}" loading="lazy"><div><h3>{E(h)}</h3><p>{E(p)}</p></div></article>'
        for k, (h, p) in enumerate(services))
    pts = "".join(f'<li><span aria-hidden="true">✓</span>{E(p)}</li>' for p in points)
    st = "".join(f"<div><b>{E(a)}</b><span>{E(b)}</span></div>" for a, b in strip)
    opts = "".join(f"<option>{E(o)}</option>" for o in ["Full groom", "Bath and blow dry", "Nails and ears", "Puppy's first groom", "Not sure yet"])
    msg_tpl = f"Hi {who}, it's {{name}}. I'd like to book {{sv}} for {{dog}}."
    return f"""<!DOCTYPE html>
<html lang="{LANG[country]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{E(name)} | Dog grooming in {E(city)}</title>
<meta name="robots" content="noindex, nofollow">
<meta name="description" content="{E(name)}: dog grooming in {E(area)}. {E(badge)}.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?{t['gf']}&display=swap" rel="stylesheet">
<style>
:root{{color-scheme:light;--ink:{t['ink']};--soft:{t['soft']};--a:{t['a']};--a2:{t['a2']};--tint:{t['tint']};--b:{t['b']};--deco:{t['deco']};--line:#ece9ef}}
*{{box-sizing:border-box;min-width:0}}
html{{scroll-behavior:smooth;scroll-padding-top:76px}}
body{{margin:0;background:#fff;color:var(--ink);font:17px/1.6 {t['fb']},system-ui,sans-serif;overflow-x:clip}}
img{{max-width:100%;display:block}}
a{{color:inherit}}
h1,h2,h3{{font-family:{t['fh']},Georgia,serif;font-weight:{t['hw']};line-height:1.08;margin:0}}
h1{{font-size:clamp(38px,5.6vw,68px);text-wrap:balance}}
h2{{font-size:clamp(30px,3.8vw,46px);text-wrap:balance}}
h3{{font-size:22px}}
p{{margin:0}}
.wrap{{max-width:1180px;margin:0 auto;padding-inline:max(5vw,16px)}}
.band{{padding-block:clamp(52px,7vw,100px)}}
.note{{background:#1c1b22;color:#e4e1ec;font-size:13px;text-align:center;padding:8px 16px}}
.note b{{color:#fff}}
nav{{position:sticky;top:0;z-index:5;background:rgba(255,255,255,.94);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}}
nav .wrap{{display:flex;align-items:center;gap:16px;padding-block:12px}}
.logo{{display:flex;align-items:center;gap:10px;text-decoration:none;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:20px;line-height:1.05}}
.logo i{{flex:none;width:42px;height:42px;border-radius:14px;background:var(--a);color:#fff;display:grid;place-items:center;font:800 16px {t['fb']},sans-serif;font-style:normal}}
.logo small{{display:block;font:600 12.5px {t['fb']},sans-serif;color:var(--soft);margin-top:3px}}
.links{{display:flex;gap:22px;margin-left:auto;font-weight:700;font-size:15px}}
.links a{{text-decoration:none;color:var(--soft)}}.links a:hover{{color:var(--ink)}}
.btn{{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;padding:0 24px;border-radius:999px;font-weight:800;text-decoration:none;border:0;cursor:pointer;font-size:16px;font-family:inherit}}
.btn.a{{background:var(--a);color:#fff}}.btn.a:hover{{background:var(--a2)}}
.btn.w{{background:#25d366;color:#0b2e17}}
.btn.soft{{background:#fff;color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink)}}
.btn:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{{outline:3px solid var(--b);outline-offset:2px}}
nav .btn{{min-height:42px;padding:0 18px;font-size:15px}}
.hero{{background:var(--tint);overflow:hidden}}
.hero .wrap{{display:grid;grid-template-columns:1.05fr 1fr;align-items:center;gap:clamp(24px,4vw,56px);padding-block:clamp(36px,5vw,72px)}}
.lead{{font-size:clamp(18px,1.6vw,21px);color:var(--soft);margin:20px 0 28px;max-width:540px}}
.badge{{display:inline-flex;align-items:center;gap:10px;background:#fff;border-radius:999px;padding:8px 16px 8px 12px;font-weight:800;font-size:15px;margin-bottom:22px;box-shadow:0 8px 24px -14px rgba(0,0,0,.35)}}
.badge i{{color:#f5a300;font-style:normal;letter-spacing:2px}}
.cta{{display:flex;flex-wrap:wrap;gap:12px}}
.pic{{position:relative}}
.pic img{{width:100%;aspect-ratio:4/4.3;object-fit:cover;border-radius:220px 220px 32px 32px;box-shadow:0 30px 60px -30px rgba(0,0,0,.45)}}
.pic .deco{{position:absolute;width:42%;aspect-ratio:1;border-radius:50%;background:var(--deco);right:-6%;top:-6%;z-index:0;opacity:.85}}
.pic img{{position:relative;z-index:1}}
.chip{{position:absolute;z-index:2;left:-4%;bottom:7%;background:#fff;border-radius:18px;padding:14px 18px;max-width:270px;box-shadow:0 18px 40px -18px rgba(0,0,0,.4);font-size:14.5px;line-height:1.4}}
.chip b{{display:block;font-size:16px;margin-bottom:2px}}
.strip{{border-bottom:1px solid var(--line)}}
.strip .wrap{{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding-block:22px}}
.strip div{{display:flex;flex-direction:column}}
.strip b{{font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:24px}}
.strip span{{color:var(--soft);font-size:14.5px}}
.head{{display:flex;justify-content:space-between;align-items:end;gap:24px;margin-bottom:36px;flex-wrap:wrap}}
.head p{{color:var(--soft);max-width:460px}}
.svc{{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}}
.s{{background:#fff;border:1px solid var(--line);border-radius:24px;overflow:hidden}}
.s img{{aspect-ratio:4/3;object-fit:cover;width:100%}}
.s div{{padding:18px 20px 22px}}
.s p{{color:var(--soft);font-size:15.5px;margin-top:6px}}
.small{{color:var(--soft);font-size:14px;margin-top:18px}}
.say{{background:var(--tint)}}
.say .wrap{{display:grid;grid-template-columns:1fr 1fr;gap:clamp(24px,4vw,56px);align-items:center}}
.say img{{border-radius:32px;aspect-ratio:5/4;object-fit:cover;width:100%}}
.say ul{{list-style:none;padding:0;margin:26px 0 0;display:grid;gap:14px}}
.say li{{background:#fff;border-radius:18px;padding:16px 18px;display:flex;gap:12px;font-weight:600}}
.say li span{{flex:none;width:28px;height:28px;border-radius:50%;background:var(--a);color:#fff;display:grid;place-items:center;font-size:15px}}
.stars{{color:#f5a300;letter-spacing:3px;font-size:20px;margin-top:14px}}
.bookgrid{{display:grid;grid-template-columns:1fr 1.1fr;gap:clamp(24px,4vw,56px)}}
.bookgrid > div p{{color:var(--soft);margin-top:12px}}
.phone{{display:inline-block;font-family:{t['fh']},serif;font-weight:{t['hw']};font-size:32px;margin:22px 0 14px;text-decoration:none}}
.where{{margin-top:18px;color:var(--soft)}}
form{{background:var(--tint);border-radius:28px;padding:clamp(20px,3vw,32px);display:grid;gap:14px}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:14px}}
label{{display:grid;gap:6px;font-weight:700;font-size:15px}}
input,select,textarea{{font:inherit;font-weight:400;padding:12px 14px;border-radius:14px;border:1px solid #d9d4df;background:#fff;color:var(--ink)}}
textarea{{min-height:96px;resize:vertical}}
form small{{color:var(--soft)}}
.fbtns{{display:flex;flex-wrap:wrap;gap:10px}}
footer{{background:var(--ink);color:#e9e6ee;font-size:14.5px}}
footer .wrap{{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap;padding-block:30px}}
footer div:last-child{{max-width:520px;color:#bdb7c8}}
.bar{{display:none}}
@media (max-width:900px){{
 .hero .wrap,.say .wrap,.bookgrid{{grid-template-columns:1fr}}
 .svc{{grid-template-columns:1fr 1fr}}
 .strip .wrap{{grid-template-columns:1fr 1fr}}
 .links{{display:none}}
 nav .btn{{margin-left:auto}}
 .chip{{left:4%}}
}}
@media (max-width:560px){{
 .svc,.two{{grid-template-columns:1fr}}
 .bar{{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:6;gap:10px;padding:10px 14px;background:#fff;border-top:1px solid var(--line)}}
 .bar .btn{{flex:1}}
 body{{padding-bottom:72px}}
}}
</style>
</head>
<body>
<div class="note"><b>Sample website</b> made for {E(name)} by Naelao. It isn't live on Google, and details are for {E(who)} to check.</div>
<nav><div class="wrap">
  <a class="logo" href="#top"><i>{E(mono)}</i><span>{E(logo)}<small>Dog grooming, {E(city)}</small></span></a>
  <div class="links"><a href="#services">Services</a><a href="#reviews">Reviews</a><a href="#book">Book</a></div>
  <a class="btn a" href="#book">Book a groom</a>
</div></nav>
<header class="hero" id="top"><div class="wrap">
  <div>
    <div class="badge"><i>★★★★★</i>{E(badge)}</div>
    <h1>{E(h1)}</h1>
    <p class="lead">{E(lead)}</p>
    <div class="cta"><a class="btn a" href="#book">Book a groom</a><a class="btn w" href="https://wa.me/{wa}" rel="noopener">WhatsApp {E(who)}</a></div>
  </div>
  <div class="pic">
    <span class="deco" aria-hidden="true"></span>
    <img src="{U.format(pics[0][0], 1100)}" alt="{E(pics[0][1])}" fetchpriority="high">
    <div class="chip"><b>{E(rating)} stars on Google</b>{E(points[0])}</div>
  </div>
</div></header>
<section class="strip"><div class="wrap">{st}</div></section>
<section class="band" id="services"><div class="wrap">
  <div class="head"><h2>What {E(who)} does</h2><p>Every dog is groomed one at a time, at their own pace.</p></div>
  <div class="svc">{svc}</div>
  <p class="small">Services and prices go in once {E(who)} confirms them.</p>
</div></section>
<section class="band say" id="reviews"><div class="wrap">
  <img src="{U.format(pics[1][0], 1100)}" alt="{E(pics[1][1])}" loading="lazy">
  <div>
    <h2>What owners say on Google</h2>
    <div class="stars" aria-label="{E(rating)} stars">★★★★★</div>
    <p style="color:var(--soft);margin-top:6px">{E(rating)} stars from {reviews} reviews. The points owners mention most:</p>
    <ul>{pts}</ul>
  </div>
</div></section>
<section class="band" id="book"><div class="wrap bookgrid">
  <div>
    <h2>Book your dog in</h2>
    <p>Send your dog's name, breed and the groom you'd like, and {E(who)} will reply with a time.</p>
    <a class="phone" href="tel:{phone}">{E(phd)}</a>
    <div class="fbtns"><a class="btn w" href="https://wa.me/{wa}" rel="noopener">Message on WhatsApp</a><a class="btn soft" href="tel:{phone}">Call</a></div>
    <div class="where"><b>Where:</b> {E(place)}</div>
  </div>
  <form id="f">
    <div class="two">
      <label for="nm">Your name<input id="nm" autocomplete="name" required></label>
      <label for="dg">Dog's name and breed<input id="dg" placeholder="e.g. Bella, cockapoo" required></label>
    </div>
    <label for="sv">What would you like?<select id="sv">{opts}</select></label>
    <label for="ms">Anything {E(who)} should know?<textarea id="ms" placeholder="Nervous with dryers, best days for you…"></textarea></label>
    <button class="btn w" type="submit">Send on WhatsApp</button>
    <small>Opens WhatsApp with your details filled in. Nothing is sent until you press send.</small>
  </form>
</div></section>
<footer><div class="wrap">
  <div><b>{E(name)}</b><br>{E(area)} · <a href="tel:{phone}">{E(phd)}</a></div>
  <div>Review points are summarised from the public Google listing. Photos are stock images until {E(who)}'s own photos go in.</div>
</div></footer>
<div class="bar"><a class="btn a" href="#book">Book</a><a class="btn w" href="https://wa.me/{wa}" rel="noopener">WhatsApp</a></div>
<script>{{
const f=document.getElementById('f');
f.addEventListener('submit',e=>{{e.preventDefault();
const v=id=>document.getElementById(id).value.trim();
const body={json.dumps(msg_tpl)}.replace('{{name}}',v('nm')).replace('{{dog}}',v('dg')).replace('{{sv}}',v('sv').toLowerCase())+(v('ms')?' '+v('ms'):'');
location.href='https://wa.me/{wa}?text='+encodeURIComponent(body);}});
}}</script>
</body>
</html>
"""


def main():
    for i, g in enumerate(G):
        d = OUT / g[0]
        d.mkdir(parents=True, exist_ok=True)
        (d / "index.html").write_text(page(i, g))
        (d / "robots.txt").write_text("User-agent: *\nDisallow: /\n")
    print("built", len(G))


if __name__ == "__main__":
    main()
