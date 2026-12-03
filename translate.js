// Translates lyric lines with Google Translate's free web endpoint (no key needed).
// It's unofficial, so it may stop working someday; the app just shows no translation then.
const cache = new Map();
const URL_BASE = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=';

async function translateChunk(text, to) {
  const url = URL_BASE + encodeURIComponent(to);
  const opts = { signal: AbortSignal.timeout(12000) };
  let res = await fetch(url, {
    ...opts, method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ q: text }).toString(),
  });
  if (!res.ok && text.length < 1500) res = await fetch(url + '&q=' + encodeURIComponent(text), opts);
  if (!res.ok) throw new Error('translate HTTP ' + res.status);
  const data = await res.json();
  const out = (data[0] || []).map(x => (x && x[0]) || '').join('');
  return { src: data[2] || '', lines: out.split('\n') };
}

// texts: one string per lyric line → { src: 'th', lines: [...] } in the same order
async function translateLines(texts, to) {
  const key = to + '\u0000' + texts.join('\n');
  if (cache.has(key)) return cache.get(key);

  // send in chunks so very long songs still work
  const chunks = [];
  let cur = [];
  for (const t of texts) {
    if (cur.length && (cur.join('\n').length + t.length > 3000)) { chunks.push(cur); cur = []; }
    cur.push(t.replace(/\n/g, ' '));
  }
  if (cur.length) chunks.push(cur);

  const lines = [];
  let src = '';
  for (const c of chunks) {
    const r = await translateChunk(c.join('\n'), to);
    src = src || r.src;
    // if the line count got mixed up, fall back to one request per line for this chunk
    if (r.lines.length !== c.length) {
      for (const one of c) lines.push((await translateChunk(one, to)).lines.join(' '));
    } else {
      lines.push(...r.lines);
    }
  }
  const result = { src, lines };
  cache.set(key, result);
  return result;
}

module.exports = { translateLines };
