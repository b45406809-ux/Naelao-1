// Builds a personal demo link from a prospect prep pack (see the restaurant-demo README).
// Used by make.html in the browser and by tools/links.mjs locally. Prospect data never goes into
// the repository: it travels only inside each link, in the `d` parameter (deflate-raw JSON,
// base64url, prefixed "z"; or plain JSON base64url prefixed "j").
(function (root) {
  var SYSTEMS = ['SevenRooms', 'OpenTable', 'TableSense', 'Resy', 'Tock', 'ResDiary', 'DesignMyNight', 'Tablein'];
  function str(x) { return String(x == null ? '' : x).replace(/\s+/g, ' ').trim(); }
  function clip(x, n) { x = str(x); return x.length > n ? x.slice(0, n - 1).replace(/\s+\S*$/, '') + '\u2026' : x; }
  function price(p) { return p == null || p === '' ? '' : String(p); }

  // Menu from a pack: { dinner: [{ section, items: [[dish, price]] }], dessert: [[dish, price]], notes, source }
  function fullMenu(menu, max) {
    var parts = [];
    Object.keys(menu || {}).forEach(function (k) {
      if (k === 'notes' || k === 'source' || !Array.isArray(menu[k])) return;
      var label = k.charAt(0).toUpperCase() + k.slice(1);
      var v = menu[k];
      if (v.length && Array.isArray(v[0])) { parts.push(label + ': ' + v.map(function (i) { return str(i[0]) + (price(i[1]) ? ' ' + price(i[1]) : ''); }).join(', ')); return; }
      v.forEach(function (sec) {
        if (!sec || !Array.isArray(sec.items)) return;
        parts.push(label + (sec.section ? ', ' + str(sec.section) : '') + ': ' + sec.items.map(function (i) { return str(i[0]) + (price(i[1]) ? ' ' + price(i[1]) : ''); }).join(', '));
      });
    });
    return clip(parts.join('; '), max || 1400);
  }

  // The visible link params (name, owner, cuisine, menu) plus the extra data object for `d`.
  function fromPack(pack, opts) {
    opts = opts || {};
    var dl = (pack.demoLink && pack.demoLink.params) || {};
    var r = pack.restaurant || {}, loc = (r.locations && r.locations[0]) || {};
    var method = str(pack.booking && pack.booking.method);
    var sys = SYSTEMS.filter(function (s) { return method.indexOf(s) >= 0; })[0] || '';
    var val = pack.valuePanel || {};
    var x = {
      v: 1,
      cur: str(r.currency || 'USD').toUpperCase(),
      sys: opts.sys || sys,
      about: opts.about || clip(str(r.cuisine).split(/[;(]/)[0], 70),
      addr: clip(loc.address, 120),
      tel: clip(loc.phone, 30),
      hrs: (pack.hours || []).slice(0, 8).map(function (h) { return [clip(h.days, 60), clip(h.service, 80), clip(h.time, 80)]; }),
      bk: clip(opts.bk || (pack.booking && pack.booking.notes), 400),
      full: fullMenu(pack.menu, opts.menuMax || 1800),
      faq: (pack.faq || []).slice(0, 12).map(function (f) { return [clip(f.q, 90), clip(f.a, 320)]; }),
      val: { spend: val.spend, refills: val.refills, msgs: val.msgs, wage: val.wage }
    };
    if (opts.faq) x.faq = x.faq.map(function (f) { return opts.faq[f[0]] ? [f[0], clip(opts.faq[f[0]], 320)] : f; });
    if (opts.veg) x.veg = opts.veg;
    if (opts.price) x.val.price = opts.price;
    var menu = (dl.menu || []).slice(0, 6).map(function (m) { return str(m[0]).replace(/[:;]/g, ' ') + (price(m[1]) ? ':' + price(m[1]) : ''); });
    return { name: dl.name || pack.name, owner: dl.owner || '', cuisine: dl.cuisine || 'bistro', menu: menu.join(';'), extra: x };
  }

  function b64u(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    var b = typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64');
    return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // deflate(bytes) -> Promise<Uint8Array> or null when compression is not available.
  function encodeExtra(x, deflate) {
    var bytes = new TextEncoder().encode(JSON.stringify(x));
    if (!deflate) return Promise.resolve('j' + b64u(bytes));
    return Promise.resolve(deflate(bytes)).then(function (z) { return 'z' + b64u(z); }).catch(function () { return 'j' + b64u(bytes); });
  }
  function query(link, d) {
    var q = new URLSearchParams();
    if (link.name) q.set('name', link.name);
    if (link.owner) q.set('owner', link.owner);
    q.set('cuisine', link.cuisine || 'bistro');
    if (link.menu && link.menu.split(';').length >= 2) q.set('menu', link.menu);
    if (d) q.set('d', d);
    return q.toString();
  }
  var api = { fromPack: fromPack, fullMenu: fullMenu, encodeExtra: encodeExtra, query: query };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.NaelaoPack = api;
})(this);
