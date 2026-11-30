// Minimal TOML reader for wrangler.toml files (no dependency). Supports comments, [tables],
// [[array tables]], dotted keys/headers, basic/literal strings (incl. multi-line), numbers,
// booleans, arrays (multi-line) and inline tables. Datetimes are kept as strings.
export function parseToml(text) {
  const root = {};
  let cur = root;
  let i = 0;
  const n = text.length;
  const fail = (m) => { throw new Error(`TOML: ${m} at line ${text.slice(0, i).split('\n').length}`); };
  const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\t')) i++; };
  const skipTrivia = () => { // whitespace, newlines, comments
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text[i] === '#') { while (i < n && text[i] !== '\n') i++; } else break;
    }
  };
  const readString = () => {
    const q = text[i];
    const triple = text.startsWith(q.repeat(3), i);
    if (triple) {
      i += 3; if (text[i] === '\n') i++;
      let out = '';
      while (i < n && !text.startsWith(q.repeat(3), i)) {
        if (q === '"' && text[i] === '\\') { out += unesc(); } else out += text[i++];
      }
      i += 3; return out;
    }
    i++;
    let out = '';
    while (i < n && text[i] !== q) {
      if (text[i] === '\n') fail('unterminated string');
      if (q === '"' && text[i] === '\\') out += unesc(); else out += text[i++];
    }
    i++; return out;
  };
  const unesc = () => {
    i++; const c = text[i++];
    const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
    if (c in map) return map[c];
    if (c === 'u') { const h = text.slice(i, i + 4); i += 4; return String.fromCharCode(parseInt(h, 16)); }
    if (c === 'U') { const h = text.slice(i, i + 8); i += 8; return String.fromCodePoint(parseInt(h, 16)); }
    if (c === '\n') { while (/\s/.test(text[i] ?? '')) i++; return ''; }
    return c;
  };
  const readKey = () => {
    const parts = [];
    for (;;) {
      ws();
      if (text[i] === '"' || text[i] === "'") parts.push(readString());
      else { const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i, i + 200)); if (!m) fail('bad key'); parts.push(m[0]); i += m[0].length; }
      ws();
      if (text[i] === '.') { i++; continue; }
      return parts;
    }
  };
  const readValue = () => {
    ws();
    const c = text[i];
    if (c === '"' || c === "'") return readString();
    if (c === '[') {
      i++; const arr = [];
      for (;;) {
        skipTrivia();
        if (text[i] === ']') { i++; return arr; }
        arr.push(readValue()); skipTrivia();
        if (text[i] === ',') i++;
      }
    }
    if (c === '{') {
      i++; const obj = {};
      for (;;) {
        skipTrivia();
        if (text[i] === '}') { i++; return obj; }
        const k = readKey(); ws(); if (text[i] !== '=') fail('expected ='); i++;
        setPath(obj, k, readValue()); skipTrivia();
        if (text[i] === ',') i++;
      }
    }
    const m = /^[^\s,\]}#]+/.exec(text.slice(i, i + 200));
    if (!m) fail('bad value');
    i += m[0].length;
    const v = m[0];
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (/^[+-]?(inf|nan)$/.test(v)) return Number(v.replace('inf', 'Infinity'));
    if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(v)) return Number(v.replace(/_/g, ''));
    if (/^0x[0-9a-f_]+$/i.test(v)) return parseInt(v.replace(/_/g, ''), 16);
    return v;
  };
  const setPath = (obj, keys, value) => {
    let o = obj;
    for (const k of keys.slice(0, -1)) {
      if (Array.isArray(o[k])) o = o[k][o[k].length - 1];
      else o = o[k] ??= {};
    }
    o[keys[keys.length - 1]] = value;
  };
  const descend = (keys, asArray) => {
    let o = root;
    keys.forEach((k, idx) => {
      const last = idx === keys.length - 1;
      if (last && asArray) { (o[k] ??= []).push({}); o = o[k][o[k].length - 1]; return; }
      if (Array.isArray(o[k])) o = o[k][o[k].length - 1];
      else o = o[k] ??= {};
    });
    return o;
  };
  for (;;) {
    skipTrivia();
    if (i >= n) break;
    if (text[i] === '[') {
      const arr = text[i + 1] === '[';
      i += arr ? 2 : 1;
      const keys = readKey(); ws();
      i += arr ? 2 : 1;
      cur = descend(keys, arr);
    } else {
      const k = readKey(); ws();
      if (text[i] !== '=') fail('expected =');
      i++;
      setPath(cur, k, readValue());
    }
  }
  return root;
}
