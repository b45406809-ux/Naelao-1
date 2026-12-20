// Live answers for typed messages in the restaurant demo.
// Typed guest and owner messages go to /api/chat (GLM 5.3 Flash behind daily and per-visitor
// caps). The model can only change the demo's bookings through the actions checked below.
// If the call is refused, capped, slow or fails, the page uses its scripted answers instead.
(function () {
  if (typeof Component === 'undefined') return;
  var P = Component.prototype;
  var scriptedGuest = P.respond, scriptedOwner = P.ownerSay;
  var VKEY = 'naelao-demo-visitor';
  var visitor = (function () { try { var v = localStorage.getItem(VKEY); if (!v) { v = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem(VKEY, v); } return v; } catch (e) { return 'anon'; } })();
  var code = new URLSearchParams(location.search).get('k') || '';
  var FULL = { '7:00': 1, '7:30': 1 };
  var TYPING = '\u2026';

  function toMin(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); if (!m) return -1; var h = +m[1]; if (h < 12) h += 12; return h * 60 + (+m[2]); }
  function okTime(t) { var m = toMin(t); return m >= 17 * 60 && m <= 22 * 60 + 15; }
  function cleanName(n) { var x = String(n || '').replace(/[^A-Za-z' -]/g, '').trim().split(/\s+/)[0] || ''; return x ? x.charAt(0).toUpperCase() + x.slice(1, 30) : ''; }
  function findRef(s, ref) { var m = /mt-?\s?(\d{4})/i.exec(String(ref || '')); if (!m) return null; var id = 'MT-' + m[1]; return s.bookings.find(function (b) { return b.id === id && b.status !== 'Cancelled'; }) || null; }

  // Facts from a prospect link (d=...): the restaurant's own address, hours, menu and FAQ.
  function realFacts(N, s) {
    var p = N.p, X = N.x, curName = { USD: 'US dollars', GBP: 'pounds sterling', EUR: 'euros' }[N.cur] || N.cur;
    return [
      'Restaurant: ' + N.r + ', a real restaurant' + (X.about ? ' (' + X.about + ')' : '') + '; owner ' + N.owner + '. This demo was built for them from their public website. Tonight\u2019s bookings, guests and waitlist are sample data.',
      X.addr ? 'Address: ' + X.addr + (X.tel ? '. Phone: ' + X.tel : '') + '.' : '',
      'Prices are in ' + curName + ' (' + N.sym + ').',
      X.hoursLine ? 'Hours: ' + X.hoursLine + '. Today in the demo is Friday evening.' : 'Today in the demo is Friday evening.',
      X.bk ? 'Booking: ' + X.bk : '',
      'Menu: ' + (X.full || p.menu.map(function (m) { return m[0] + ' ' + m[1]; }).join('; ')) + '.',
      'Featured tonight: ' + p.special + (s.risottoLeft > 0 ? ' (only a few portions left)' : '') + '.' + (X.veg ? ' Vegetarian options: ' + X.veg + '.' : ''),
      X.faq.length ? 'From their website:\n' + X.faq.map(function (f) { return '- ' + f[0] + ' ' + f[1]; }).join('\n') : '',
      'Only state facts written here. For anything not listed (amenities such as high chairs or parking, policies, prices, dietary details), say you will check with the team and confirm. Booking notes below are what guests asked for, not facts about what the restaurant offers.',
      'Allergies: the kitchen confirms on the night; nothing is guaranteed allergen-free.',
      'Tables tonight (sample): 7:00 and 7:30 are full; other times from 5:00 to 9:30 usually have space for up to 8. Parties over 8 go to ' + N.owner + '.',
      'Cancelling needs the booking reference (starts with MT-).'
    ].filter(Boolean);
  }

  function facts(comp, s, role) {
    var N = comp.names(), p = N.p;
    var lines = N.x && N.x.real ? realFacts(N, s) : [
      'Restaurant: ' + N.r + ' (fictional), owner ' + N.owner + '. Address: 18 Harbour Lane (made up for the demo). Street parking is free after 6 pm.',
      'Hours: Tuesday to Sunday, 5 to 11 pm; kitchen last orders 10:15. Tonight is Friday.',
      'Menu tonight: ' + p.menu.map(function (m) { return m[0] + ' ' + m[1]; }).join('; ') + '. Special: ' + p.special + (s.risottoLeft > 0 ? ' (only a few portions left)' : '') + '. ' + p.soldOut + ' is sold out. Vegetarian mains: ' + p.veg + ', both can be made vegan. Nut-free dessert: ' + p.alt + '.',
      'Allergies: the kitchen can adapt most dishes but the chef confirms on the night; nothing is guaranteed allergen-free.',
      'Tables tonight: 7:00 and 7:30 are full; other times from 5:00 to 9:30 usually have space for up to 8. Parties over 8 go to the owner.',
      'Cancelling needs the booking reference (starts with MT-).'
    ];
    if (role === 'owner') {
      lines.push((N.x && N.x.real ? 'Sample bookings for the demo (notes are guest requests). ' : '') + 'Covers booked: ' + (84 + s.coverDelta) + '. Bookings tonight: ' + s.bookings.map(function (b) { return b.id + ' ' + b.name + ' ' + b.size + ' at ' + b.time + ' on ' + b.table + ' (' + b.status + (b.note ? ', ' + b.note : '') + ')'; }).join('; ') + '.');
      lines.push('Waitlist: ' + (s.wait.map(function (w) { return w.name + ' ' + w.size; }).join(', ') || 'empty') + '. Free tables: ' + (s.freeTables.join(', ') || 'none') + '.');
    }
    return lines.join('\n');
  }

  function call(payload) {
    var ctl = new AbortController(); var timer = setTimeout(function () { ctl.abort(); }, 15000);
    return fetch('/api/chat', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-demo': '1' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json(); }).catch(function () { return { live: false, reason: 'network' }; })
      .then(function (d) { clearTimeout(timer); return d || { live: false }; });
  }


  // ---- voice (browser's own speech, no paid service) ----
  // Mic: Web Speech recognition where the browser has it (Chrome, Edge, Safari); hidden elsewhere.
  // Speaker: reads bot replies aloud with speechSynthesis when switched on, and always reads the
  // reply to a question that was spoken into the mic.
  // Off for now (owner, 2026-12-20: voice is for a paid pilot). Set to true to bring the mic and
  // read-aloud buttons back; nothing else needs to change.
  var VOICE_ENABLED = false;
  var SR = VOICE_ENABLED ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  var synth = VOICE_ENABLED ? window.speechSynthesis : null;
  var VOICE_KEY = 'naelao-demo-voice';
  var voiceOn = VOICE_ENABLED && (function () { try { return localStorage.getItem(VOICE_KEY) === '1'; } catch (e) { return false; } })();
  var listening = false, rec = null, speakNext = false;
  function redraw() { if (window.__schedule) window.__schedule(); }
  function speak(text) {
    if (!synth || !text) return;
    try { synth.cancel(); var u = new SpeechSynthesisUtterance(String(text).slice(0, 400)); u.rate = 1.03; u.lang = document.documentElement.lang || 'en-US'; synth.speak(u); } catch (e) {}
  }
  function lastBot(list) { for (var i = list.length - 1; i >= 0; i--) { var m = list[i]; if (m.k === 'bot' && !m.tmp && m.t !== TYPING) return m.t; } return ''; }
  function afterReply(text) { if (voiceOn || speakNext) speak(text); speakNext = false; }
  function listen(onText) {
    if (!SR) return;
    if (listening && rec) { try { rec.stop(); } catch (e) {} return; }
    try { if (synth) synth.cancel(); } catch (e) {}
    rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = false; rec.maxAlternatives = 1;
    rec.onresult = function (e) { var t = e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript; if (t && t.trim()) { speakNext = true; onText(t.trim()); } };
    rec.onend = function () { listening = false; rec = null; redraw(); };
    rec.onerror = function () { listening = false; rec = null; redraw(); };
    try { rec.start(); listening = true; } catch (e) { listening = false; }
    redraw();
  }
  var renderVals = P.renderVals;
  P.renderVals = function () {
    var v = renderVals.call(this), comp = this;
    v.micOk = !!SR; v.speakOk = !!synth;
    v.micLabel = listening ? 'Listening, press to stop' : 'Ask by voice';
    v.micBorder = listening ? '#FF5C5C' : '#3A3A3A'; v.micBgDark = listening ? '#4A1F1F' : 'transparent';
    v.micBorderLight = listening ? '#C0392B' : '#D9CFC1'; v.micBgLight = listening ? '#F8DCD7' : 'transparent';
    v.voiceOnStr = voiceOn ? 'true' : 'false'; v.voiceWaves = voiceOn ? '1' : '0.25';
    v.voiceLabel = voiceOn ? 'Replies are read aloud, press to mute' : 'Read replies aloud';
    v.voiceFgDark = voiceOn ? '#2D8CFF' : '#9A9A9A'; v.voiceFgLight = voiceOn ? '#8A4B12' : '#8C8172';
    v.toggleVoice = function () { voiceOn = !voiceOn; try { localStorage.setItem(VOICE_KEY, voiceOn ? '1' : '0'); } catch (e) {} if (!voiceOn && synth) synth.cancel(); redraw(); };
    v.micO = function () { listen(function (t) { comp.ownerSay(t); }); };
    v.micS = function () { listen(function (t) { comp.put({ sDraft: t }); comp.siteSay(); }); };
    return v;
  };

  // ---- guest (website chat) ----
  function guestLive(comp, text) {
    var s0 = comp.cur();
    var history = s0.guest.slice(-7, -1).map(function (m) { return { from: m.k === 'guest' ? 'user' : 'bot', t: m.t }; });
    comp.setState(comp.apply(s0, { guest: s0.guest.concat([{ k: 'bot', t: TYPING, tmp: true }]) }));
    var N = comp.names();
    call({ role: 'guest', text: text, visitor: visitor, code: code, history: history, facts: { restaurant: N.r, owner: N.owner, bot: 'Host', real: !!N.x.real, text: facts(comp, s0, 'guest') } }).then(function (d) {
      var s = comp.cur(); s = comp.apply(s, { guest: s.guest.filter(function (m) { return !m.tmp; }) });
      if (!d.live) comp.setState(scriptedGuest.call(comp, s, text));
      else comp.setState(applyGuest(comp, s, d.reply, d.action, text));
      afterReply(lastBot(comp.cur().guest));
    });
  }
  function applyGuest(comp, s, reply, a, text) {
    var skill = 'Live answer';
    if (a && a.type === 'book') {
      var name = cleanName(a.name), size = parseInt(a.size, 10), time = String(a.time || '').trim();
      if (!name || !(size >= 1 && size <= 8) || !okTime(time)) return comp.reply(s, reply, skill);
      if (FULL[time]) return comp.reply(s, time + ' pm is full tonight. I can offer 6:30 or 8:15 pm. Which would you like?', skill + ' \u00b7 checked availability');
      var r = comp.book(s, size, time, name);
      return comp.reply(r.s, reply.replace(/\s*$/, '') + ' Your reference is ' + r.ref + '.', skill + ' \u00b7 created reservation, owner notified');
    }
    if (a && a.type === 'cancel') {
      if (!findRef(s, a.ref)) return comp.reply(s, 'I couldn\u2019t find an active booking with that reference. Could you check your confirmation text?', skill);
      var c = comp.cancel(s, findRef(s, a.ref).id, 'Website');
      return comp.reply(c.s, reply, skill + ' \u00b7 cancelled, waitlist offered the table');
    }
    if (a && a.type === 'handoff') {
      var n = comp.apply(s, comp.push(s, 'care', { k: 'need', t: 'A guest asked: \u201c' + text + '\u201d. I answered: \u201c' + reply + '\u201d Please confirm with the kitchen.' }));
      n = comp.apply(n, { needs: Object.assign({}, n.needs, { care: true }) });
      return comp.reply(n, reply, skill + ' \u00b7 Guest care told');
    }
    return comp.reply(s, reply, skill);
  }
  P.guestSay = function (text) {
    if (!text || !text.trim()) return;
    var s = this.cur(); text = text.trim().slice(0, 500);
    this.setState(this.apply(s, { guest: s.guest.concat([{ k: 'guest', t: text }]), gDraft: '' }));
    guestLive(this, text);
  };
  P.siteSay = function () {
    var t = this.cur().sDraft; if (!t || !t.trim()) return;
    var s = this.cur(); t = t.trim().slice(0, 500);
    this.setState(this.apply(s, { guest: s.guest.concat([{ k: 'guest', t: t }]), sDraft: '' }));
    guestLive(this, t);
  };

  // ---- owner (bot chats) ----
  var BOTS = { maison: null, host: 'Host', care: 'Guest care', menu: 'Menu', reviews: 'Reviews', supplies: 'Supplies' };
  P.ownerSay = function (text) {
    if (!text || !text.trim()) return;
    var comp = this; text = text.trim().slice(0, 500);
    var s0 = comp.cur(); var a = s0.active;
    var history = (s0.feeds[a] || []).slice(-6).map(function (m) { return { from: m.k === 'owner' ? 'user' : 'bot', t: (m.from ? m.from + ': ' : '') + m.t }; });
    var n0 = comp.apply(s0, comp.push(s0, a, { k: 'owner', t: text }, false)); n0 = comp.apply(n0, { oDraft: '' });
    n0 = comp.apply(n0, comp.push(n0, a, { k: 'bot', t: TYPING, tmp: true }, false));
    comp.setState(n0);
    var N = comp.names();
    call({ role: 'owner', text: text, visitor: visitor, code: code, history: history, facts: { restaurant: N.r, owner: N.owner, bot: BOTS[a] || N.mgr, real: !!N.x.real, text: facts(comp, s0, 'owner') } }).then(function (d) {
      var s = comp.cur(); var feeds = Object.assign({}, s.feeds); feeds[a] = (feeds[a] || []).filter(function (m) { return !m.tmp; });
      s = comp.apply(s, { feeds: feeds });
      if (!d.live) {
        // Scripted fallback: ownerSay pushes the owner line again, so drop it first.
        var viewing = s.active;
        feeds = Object.assign({}, s.feeds); feeds[a] = feeds[a].slice(0, -1); s = comp.apply(s, { feeds: feeds, active: a });
        comp.state = s; scriptedOwner.call(comp, text);
        if (viewing !== a) comp.put({ active: viewing });
        afterReply(lastBot(comp.cur().feeds[a] || []));
        return;
      }
      comp.setState(applyOwner(comp, s, a, d.reply, d.action));
      afterReply(lastBot(comp.cur().feeds[a] || []));
    });
  };
  function say(comp, s, a, t) { return comp.apply(s, comp.push(s, a, { k: 'bot', t: t }, false)); }
  function applyOwner(comp, s, a, reply, act) {
    var b, n;
    if (act && act.type === 'move') {
      b = findRef(s, act.ref); var time = String(act.time || '').trim();
      if (!b || !okTime(time)) return say(comp, s, a, 'I couldn\u2019t make that change: ' + (!b ? 'I can\u2019t find that booking.' : 'that time is outside opening hours.'));
      var from = b.time;
      n = comp.apply(s, { bookings: s.bookings.map(function (x) { return x.id === b.id ? Object.assign({}, x, { time: time }) : x; }) });
      if (a !== 'host') n = comp.apply(n, comp.push(n, 'host', { k: 'bot', t: 'Moved ' + b.name + ' (' + b.id + ') from ' + from + ' to ' + time + ' on ' + b.table + ', and texted the guest.' }));
      return say(comp, n, a, reply);
    }
    if (act && act.type === 'cancel') {
      b = findRef(s, act.ref);
      if (!b) return say(comp, s, a, 'I couldn\u2019t find an active booking with that reference.');
      var c = comp.cancel(s, b.id, 'Owner'); return say(comp, c.s, a, reply);
    }
    if (act && act.type === 'book') {
      var name = cleanName(act.name), size = parseInt(act.size, 10), t2 = String(act.time || '').trim();
      if (!name || !(size >= 1 && size <= 8) || !okTime(t2)) return say(comp, s, a, reply);
      var r = comp.book(s, size, t2, name, 'owner\u2019s message'); return say(comp, r.s, a, reply.replace(/\s*$/, '') + ' Reference ' + r.ref + '.');
    }
    if (act && act.type === 'note') {
      b = findRef(s, act.ref); var note = String(act.note || '').replace(/[^\w ,.'-]/g, '').slice(0, 40);
      if (!b || !note) return say(comp, s, a, reply);
      n = comp.apply(s, { bookings: s.bookings.map(function (x) { return x.id === b.id ? Object.assign({}, x, { note: x.note ? x.note + ', ' + note : note }) : x; }) });
      return say(comp, n, a, reply);
    }
    if (act && act.type === 'soldout') {
      n = a === 'menu' ? s : comp.apply(s, comp.push(s, 'menu', { k: 'bot', t: 'Marked ' + String(act.item || 'that dish').slice(0, 40) + ' as sold out on the website.' }));
      return say(comp, n, a, reply);
    }
    return say(comp, s, a, reply);
  }
})();
