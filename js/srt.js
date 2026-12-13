// Subtitle parsing and sentence building. Works for any srt/vtt the user opens (no sample data).

const TIME = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
const toSec = t => { const p = t.replace(',', '.').split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };

/** srt/vtt text -> [{a, b, txt, spk}] ; "[Speaker N] text" (Vibe) sets spk, untagged lines keep the previous speaker. */
export function parseCues(text) {
  const out = [];
  let lastSpk = '';
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const ti = lines.findIndex(l => TIME.test(l));
    if (ti < 0) continue;
    const m = lines[ti].match(TIME);
    let txt = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    let spk = lastSpk;
    const sp = txt.match(/^\[([^\]]{1,40})\]\s*/);
    if (sp) { spk = sp[1].trim(); txt = txt.slice(sp[0].length); lastSpk = spk; }
    if (!txt) continue;
    out.push({ a: toSec(m[1]), b: toSec(m[2]), txt, spk });
  }
  return out.sort((x, y) => x.a - y.a);
}

// Sound tags and filler-only cues that are not speech to study.
const NOISE = /^[\s*\[(♪#~-]*(music|applause|laughter|silence|noise|inaudible|blank_audio|음악|박수)[\s*\])♪#~.-]*$/i;
const ABBR = /^(Dr|Mr|Ms|Mrs|vs|e\.g|i\.e|U\.S|etc|approx|No)\.$/i;

/**
 * Cues -> sentences. Words are timed by spreading each cue evenly; a sentence ends at . ? !
 * (or after 40 words, or a speaker change after a pause). Speaker = majority of its words.
 */
export function buildSentences(cues) {
  const out = [];
  let buf = [], t0 = 0, t1 = 0, cnt = {}, sp = '', lastEnd = 0;
  const flush = () => {
    if (!buf.length) return;
    let best = '', bn = 0;
    for (const k in cnt) if (cnt[k] > bn) { bn = cnt[k]; best = k; }
    const en = buf.join(' ');
    out.push({ id: 's' + out.length, en, t0: +t0.toFixed(2), t1: +t1.toFixed(2), spk: best, nm: NOISE.test(en) || !/[a-z]/i.test(en) });
    buf = []; cnt = {};
  };
  for (const c of cues) {
    if (NOISE.test(c.txt)) { flush(); out.push({ id: 's' + out.length, en: c.txt, t0: c.a, t1: c.b, spk: '', nm: true }); lastEnd = c.b; continue; }
    if (c.spk !== sp && buf.length && c.a - lastEnd > 1.2) flush();
    sp = c.spk;
    const ws = c.txt.split(/\s+/).filter(Boolean);
    ws.forEach((w, i) => {
      const t = c.a + (c.b - c.a) * i / Math.max(1, ws.length);
      if (!buf.length) t0 = t;
      buf.push(w);
      t1 = c.a + (c.b - c.a) * (i + 1) / Math.max(1, ws.length);
      if (sp) cnt[sp] = (cnt[sp] || 0) + 1;
      if (/[.?!]["”')]*$/.test(w) && !ABBR.test(w)) flush();
    });
    lastEnd = c.b;
    if (buf.length > 40) flush();
  }
  flush();
  // ids stable by order
  out.forEach((s, i) => { s.id = 's' + i; });
  return out;
}

/** Index of the sentence playing at time t (last sentence whose start <= t). */
export function sentenceAt(sents, t) {
  let lo = 0, hi = sents.length - 1, ans = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (sents[m].t0 <= t + 0.05) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

export const fmtT = x => { x = Math.max(0, x || 0); const h = Math.floor(x / 3600), m = Math.floor(x % 3600 / 60), s = Math.floor(x % 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
