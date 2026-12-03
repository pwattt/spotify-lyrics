// Looks up lyrics on LRCLIB (https://lrclib.net) and parses synced (LRC) lyrics.
const API = 'https://lrclib.net/api';
const HEADERS = { 'User-Agent': 'SpotifyLyricsOverlay/1.0 (personal project)' };

// "Song - Remastered 2011" / "Song (feat. X)" -> "Song"
function cleanTitle(title) {
  return title
    .replace(/\s+-\s+.*(remaster|version|edit|live|mix|mono|stereo).*$/i, '')
    .replace(/\s*[\(\[][^\)\]]*(feat\.|ft\.|with |remaster|version|edit|live)[^\)\]]*[\)\]]/gi, '')
    .trim();
}

function firstArtist(artist) {
  return artist.split(/,|&| feat\.| ft\./i)[0].trim();
}

// "[01:23.45] text" -> [{ t: 83450, text: 'text' }], sorted by time
function parseLrc(lrc) {
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) {
      lines.push({ t: Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text });
    }
  }
  return lines.sort((a, b) => a.t - b.t);
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
  return res.json();
}

// Same song title? Compare without anything in brackets, "feat.", punctuation, spaces or case.
// "PLEASE" vs "ไหล่อ่อน (Soft Shoulder) x วอนเทวดา (Please Mr. Angel)" → different songs.
function normTitle(t) {
  return cleanTitle(String(t || ''))
    .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')       // drop (…) and […]
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');                // keep only letters/digits (any language)
}
function sameTitle(a, b) {
  const x = normTitle(a), y = normTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // allow small extras like "Song" vs "Song Remastered" – but not a totally different name
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return long.startsWith(short) && short.length / long.length >= 0.6;
}

function pickBest(results, durationSec, title) {
  if (!Array.isArray(results) || !results.length) return null;
  if (title) results = results.filter(r => sameTitle(r.trackName, title));   // only the same song
  if (!results.length) return null;
  const score = r =>
    (r.syncedLyrics ? 0 : 1000) + (durationSec ? Math.abs((r.duration || 0) - durationSec) : 0);
  return [...results].sort((a, b) => score(a) - score(b))[0];
}

async function findLyrics(title, artist, durationMs) {
  const durationSec = durationMs > 0 ? Math.round(durationMs / 1000) : 0;
  const tries = [];
  const q = (o) => new URLSearchParams(o).toString();

  // 1. exact match (fast, most accurate)
  if (durationSec) {
    tries.push(() => getJson(`${API}/get?${q({ track_name: title, artist_name: artist, duration: durationSec })}`));
  }
  // 2. search with full and cleaned names
  tries.push(async () => pickBest(await getJson(`${API}/search?${q({ track_name: title, artist_name: artist })}`), durationSec, title));
  const t2 = cleanTitle(title), a2 = firstArtist(artist);
  if (t2 !== title || a2 !== artist) {
    tries.push(async () => pickBest(await getJson(`${API}/search?${q({ track_name: t2, artist_name: a2 })}`), durationSec, title));
  }
  // 3. loose search
  tries.push(async () => pickBest(await getJson(`${API}/search?${q({ q: `${t2} ${a2}` })}`), durationSec, title));
  // 4. title only – for songs where Spotify and LRCLIB spell the artist differently
  //    (e.g. "Kong Huayrai" vs "ก้อง ห้วยไร่"). Since the artist isn't checked, only accept a
  //    result whose length matches the song (±3 s), so a different song with the same name isn't used.
  if (durationSec) {
    const titleOnly = async (params) => {
      const list = await getJson(`${API}/search?${q(params)}`);
      const ok = (list || []).filter(r => r.syncedLyrics && Math.abs((r.duration || 0) - durationSec) <= 3);
      return pickBest(ok, durationSec, title);
    };
    tries.push(() => titleOnly({ track_name: title }));
    if (t2 !== title) tries.push(() => titleOnly({ track_name: t2 }));
  }

  let fallback = null, alt = null;   // alt = closest synced lyrics from a different-length version
  let reached = false, lastErr = null;  // did any request actually get an answer from the server?
  for (const attempt of tries) {
    let r;
    try { r = await attempt(); reached = true; } catch (e) { lastErr = e; console.error('[lyrics]', e.message); continue; }
    if (!r) continue;
    // Strict: only trust lyrics made for a version of the same length (±3 s).
    // A different version (live, remix, sped up…) would be out of sync, so skip it.
    if (durationSec && r.duration && Math.abs(r.duration - durationSec) > 3) {
      const diff = Math.round(r.duration - durationSec);
      if (r.syncedLyrics && (!alt || Math.abs(diff) < Math.abs(alt.diff))) alt = { diff, lines: parseLrc(r.syncedLyrics) };
      continue;
    }
    if (r.instrumental) return { status: 'instrumental' };
    if (r.syncedLyrics) return { status: 'synced', lines: parseLrc(r.syncedLyrics) };
    if (r.plainLyrics && !fallback) fallback = { status: 'plain', text: r.plainLyrics };
  }
  if (alt) return { status: 'mismatch', diff: alt.diff, altLines: alt.lines };
  if (!reached) throw lastErr || new Error('lyrics server unreachable');   // offline → retry later
  return fallback || { status: 'none' };
}

module.exports = { findLyrics, parseLrc, cleanTitle, firstArtist, sameTitle };
