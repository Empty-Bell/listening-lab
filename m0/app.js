'use strict';
// Listening Lab M0: verifies background playback, earbud buttons (Media Session),
// sentence-boundary accuracy with the screen off, and Google Drive (drive.file) sharing.

const $ = id => document.getElementById(id);
const audio = $('player');
const DEVICE = /Android/i.test(navigator.userAgent) ? '폰' : 'PC';
const LOG_KEY = 'll-m0-log';
const MAX_LOG = 3000;

let cues = [];          // [{start, end, text, speaker}]
let idx = -1;
let marks = new Set();
let audioName = '';
let audioBlob = null;   // File or Blob currently loaded
let srtText = '';
let srtName = '';

// ---------- log ----------
let log = [];
try { log = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch { log = []; }
let saveTimer = null;
function L(ev, extra = {}) {
  const e = { t: Date.now(), ev, vis: document.visibilityState, ct: +audio.currentTime.toFixed(3), i: idx, ...extra };
  log.push(e);
  if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(LOG_KEY, JSON.stringify(log)), 300);
  if (document.visibilityState === 'visible') renderLogTail();
}
function flushLog() { localStorage.setItem(LOG_KEY, JSON.stringify(log)); }

// ---------- subtitles ----------
const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
function toSec(m) { return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000; }
function parseSubs(text) {
  const out = [];
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter(Boolean);
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    const ma = a.match(TIME), mb = b.match(TIME);
    if (!ma || !mb) continue;
    let body = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    let speaker = '';
    const sp = body.match(/^\[([^\]]+)\]\s*/);
    if (sp) { speaker = sp[1]; body = body.slice(sp[0].length); }
    if (body) out.push({ start: toSec(ma), end: toSec(mb), text: body, speaker });
  }
  return out.sort((x, y) => x.start - y.start);
}
function fakeCues(duration) {
  const out = [];
  for (let s = 0, n = 1; s < duration; s += 5, n++) out.push({ start: s, end: Math.min(s + 5, duration), text: `구간 ${n} (자막 없이 5초 단위)`, speaker: '' });
  return out;
}
function cueAt(t) {
  if (!cues.length) return -1;
  let lo = 0, hi = cues.length - 1, ans = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

// ---------- loading ----------
function loadAudio(blob, name) {
  audioBlob = blob; audioName = name;
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(blob);
  idx = -1; marks = new Set(); cues = [];
  L('load', { name, bytes: blob.size });
}
audio.addEventListener('loadedmetadata', () => {
  if (srtText) cues = parseSubs(srtText);
  if (!cues.length) cues = fakeCues(audio.duration);
  $('fileInfo').textContent = `${audioName} · ${fmt(audio.duration)} · 문장 ${cues.length}개${srtText ? '' : ' (가짜 5초 구간)'}`;
  setMetadata(); tick();
});
$('audioFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadAudio(f, f.name); });
$('srtFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  srtText = await f.text(); srtName = f.name;
  cues = parseSubs(srtText);
  $('fileInfo').textContent = `자막 ${cues.length}문장 불러옴`;
  L('srt', { name: f.name, n: cues.length });
  if (audio.duration) { setMetadata(); tick(); }
});

// ---------- playback ----------
function fmt(s) { if (!isFinite(s)) return '0:00'; s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }
function setMetadata() {
  if (!('mediaSession' in navigator)) return;
  const c = cues[idx];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: c ? c.text.slice(0, 80) : (audioName || 'Listening Lab'),
    artist: c ? `${$('loopMode').checked ? '🔁 ' : ''}${marks.has(idx) ? '★ ' : ''}${idx + 1}/${cues.length}${c.speaker ? ' · ' + c.speaker : ''}` : 'Listening Lab',
    album: audioName || 'M0',
    artwork: [{ src: new URL('icon.svg', location.href).href, sizes: '512x512', type: 'image/svg+xml' }],
  });
  setPosition();
}
function setPosition() {
  if (!('mediaSession' in navigator) || !isFinite(audio.duration) || audio.duration <= 0) return;
  try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime, audio.duration - 0.001) }); } catch { }
}
function renderCue() {
  const c = cues[idx];
  $('cue').textContent = c ? `${marks.has(idx) ? '★ ' : ''}${c.text}` : '–';
  $('cueIdx').textContent = c ? `${idx + 1} / ${cues.length}${c.speaker ? ' · ' + c.speaker : ''}` : '–';
}

let lastTick = performance.now();
function tick() {
  const now = performance.now();
  const gap = now - lastTick; lastTick = now;
  if (!audio.paused && gap > 400) L('tick-gap', { ms: Math.round(gap) });
  if (!cues.length) return;
  const t = audio.currentTime;
  // loop mode: hold the current sentence
  if ($('loopMode').checked && idx >= 0 && !audio.paused) {
    const c = cues[idx];
    if (t >= c.end - 0.02) {
      L('loop', { over: +(t - c.end).toFixed(3) });
      audio.currentTime = c.start;
      return;
    }
  }
  const n = cueAt(t);
  if (n !== idx) {
    idx = n;
    if (!audio.paused) L('cue', { start: cues[n].start });
    setMetadata();
  }
  if (document.visibilityState === 'visible') {
    renderCue();
    $('clock').textContent = `${fmt(t)} / ${fmt(audio.duration)}`;
  }
}
setInterval(tick, 50);
audio.addEventListener('timeupdate', tick);

function play() { audio.play().then(() => L('play')).catch(err => L('play-failed', { err: String(err) })); }
function pause() { audio.pause(); L('pause'); }
function togglePlay() { audio.paused ? play() : pause(); }

// "다시 듣기": restart current sentence; right after a boundary (<1.5s) go to the previous one.
function back(src) {
  if (!cues.length) return;
  let target = idx < 0 ? 0 : idx;
  if (idx > 0 && audio.currentTime - cues[idx].start < 1.5) target = idx - 1;
  idx = target;
  audio.currentTime = cues[target].start;
  L('back', { src, to: target });
  setMetadata();
  if (audio.paused) play();
}
// "문장 표시": mark current sentence; right after a boundary (<1.0s) mark the previous one.
function mark(src) {
  if (!cues.length) return;
  let target = idx < 0 ? 0 : idx;
  if (idx > 0 && audio.currentTime - cues[idx].start < 1.0) target = idx - 1;
  marks.add(target);
  L('mark', { src, to: target });
  earcon();
  setMetadata();
  renderCue();
}

// "문장 반복" 켜기/끄기: right after a boundary (<1.0s) the previous sentence is the one repeated.
function toggleLoop(src) {
  if (!cues.length) return;
  const on = !$('loopMode').checked;
  if (on) {
    let target = idx < 0 ? 0 : idx;
    if (idx > 0 && audio.currentTime - cues[idx].start < 1.0) { target = idx - 1; idx = target; audio.currentTime = cues[target].start; }
  }
  $('loopMode').checked = on;
  L('loop-toggle', { src, on });
  earcon(on ? 1 : 2);
  setMetadata();
}

$('btnPlay').onclick = () => { initWebAudio(); togglePlay(); };
$('btnBack').onclick = () => back('screen');
$('btnMark').onclick = () => { initWebAudio(); mark('screen'); };
audio.addEventListener('play', () => { $('btnPlay').textContent = '일시정지'; if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; setPosition(); });
audio.addEventListener('pause', () => { $('btnPlay').textContent = '재생'; if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; L('audio-paused'); });
audio.addEventListener('ended', () => L('ended'));
audio.addEventListener('ratechange', setPosition);
document.addEventListener('visibilitychange', () => { L('visibility'); if (document.visibilityState === 'visible') { renderCue(); renderSummary(); } else flushLog(); });
window.addEventListener('pagehide', flushLog);

// ---------- Media Session (earbuds / lock screen) ----------
if ('mediaSession' in navigator) {
  const h = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, d => { L('ms:' + action); fn(d); }); } catch { L('ms-unsupported', { action }); } };
  h('play', () => play());
  h('pause', () => pause());
  h('nexttrack', () => toggleLoop('earbud'));  // Buds3 Pro: double pinch = repeat this sentence on/off
  h('previoustrack', () => mark('earbud'));    // Buds3 Pro: triple pinch = mark this sentence
  h('seekbackward', d => { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 5)); });
  h('seekforward', d => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d.seekOffset || 5)); });
  h('seekto', d => { audio.currentTime = d.seekTime; });
} else {
  L('no-mediasession');
}

// ---------- earcon ----------
let ctx = null;
function initWebAudio() { if (!ctx) { try { ctx = new AudioContext(); } catch { } } if (ctx && ctx.state === 'suspended') ctx.resume(); }
const beepUrl = (() => {
  const sr = 22050, n = Math.floor(sr * 0.12), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, k) => v.setUint8(o + k, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let k = 0; k < n; k++) { const env = Math.min(1, k / 200, (n - k) / 400); v.setInt16(44 + k * 2, Math.sin(2 * Math.PI * 1320 * k / sr) * 0.35 * env * 32767, true); }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
})();
function earcon(times = 1) {
  if (times > 1) setTimeout(() => earcon(times - 1), 180);
  const mode = $('earcon').value;
  const wasPlaying = !audio.paused;
  if (mode === 'audio') { const b = new Audio(beepUrl); b.play().catch(err => L('earcon-failed', { mode, err: String(err) })); }
  else if (mode === 'webaudio') {
    initWebAudio();
    if (ctx) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 1320; g.gain.setValueAtTime(0.25, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12); o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.13); }
    else L('earcon-failed', { mode, err: 'no AudioContext' });
  }
  if (wasPlaying && mode !== 'none') setTimeout(() => { if (audio.paused) L('earcon-interrupted', { mode }); }, 1200);
}

// ---------- summary ----------
function stats(arr) { if (!arr.length) return '–'; const avg = arr.reduce((a, b) => a + b, 0) / arr.length; return `평균 ${(avg * 1000).toFixed(0)}ms · 최대 ${(Math.max(...arr) * 1000).toFixed(0)}ms (${arr.length}회)`; }
function renderSummary() {
  const H = log.filter(e => e.vis === 'hidden'), V = log.filter(e => e.vis === 'visible');
  const cnt = (arr, ev) => arr.filter(e => e.ev === ev).length;
  const over = arr => arr.filter(e => e.ev === 'loop').map(e => Math.abs(e.over));
  const gaps = H.filter(e => e.ev === 'tick-gap').map(e => e.ms);
  const interrupted = log.filter(e => e.ev === 'earcon-interrupted').length;
  const ok = (cond, yes, no) => `<span class="${cond ? 'ok' : 'bad'}">${cond ? yes : no}</span>`;
  const hiddenCue = cnt(H, 'cue');
  $('summary').innerHTML = `
    <div><b>화면 꺼짐 재생</b> ${ok(hiddenCue > 0, `문장 전환 ${hiddenCue}회 기록됨`, '아직 기록 없음')}</div>
    <div><b>이어폰 문장 반복 켜기/끄기</b>(두 번 꼬집기) 화면 꺼짐 ${cnt(H, 'ms:nexttrack')}회 · 켜짐 ${cnt(V, 'ms:nexttrack')}회</div>
    <div><b>이어폰 문장 표시</b>(세 번 꼬집기) 화면 꺼짐 ${cnt(H, 'ms:previoustrack')}회 · 켜짐 ${cnt(V, 'ms:previoustrack')}회</div>
    <div><b>표시음 때문에 끊김</b> ${ok(interrupted === 0, '없음', interrupted + '회')}</div>
    <div><b>문장 반복 경계 오차</b> 꺼짐 ${stats(over(H))} · 켜짐 ${stats(over(V))}</div>
    <div><b>꺼짐 중 타이머 최대 지연</b> ${gaps.length ? Math.max(...gaps) + 'ms' : '–'}</div>
    <div class="hint">기기: ${DEVICE} · 로그 ${log.length}줄</div>`;
}
function renderLogTail() {
  const el = $('log');
  el.innerHTML = log.slice(-40).reverse().map(e => {
    const d = new Date(e.t);
    const rest = Object.entries(e).filter(([k]) => !['t', 'ev', 'vis', 'ct', 'i'].includes(k)).map(([k, v]) => `${k}=${v}`).join(' ');
    return `<li>${d.toLocaleTimeString()} ${e.vis === 'hidden' ? '🌙' : '☀️'} ${e.ev} @${e.ct}s #${e.i + 1} ${rest}</li>`;
  }).join('');
}
$('btnRefresh').onclick = () => { renderSummary(); renderLogTail(); };
$('btnCopy').onclick = async () => {
  const text = JSON.stringify({ device: DEVICE, ua: navigator.userAgent, log });
  try { await navigator.clipboard.writeText(text); $('btnCopy').textContent = '복사됨'; } catch { prompt('복사해 주세요', text); }
  setTimeout(() => $('btnCopy').textContent = '로그 복사', 1500);
};
$('btnClear').onclick = () => { log = []; flushLog(); renderSummary(); renderLogTail(); };
renderSummary(); renderLogTail();

// ---------- Google Drive (drive.file) ----------
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Listening Lab M0';
const DEFAULT_CLIENT_ID = '720768358278-s3dtqlsqvqivla5ha281g88fi1ee7tei.apps.googleusercontent.com'; // public OAuth client id (not a secret)
$('clientId').value = localStorage.getItem('ll-client-id') || DEFAULT_CLIENT_ID;
$('clientId').addEventListener('change', () => localStorage.setItem('ll-client-id', $('clientId').value.trim()));
let token = null, tokenExp = 0, tokenClient = null;
const status = msg => { $('driveStatus').textContent = msg; };

function getToken(interactive = true) {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 60000) return resolve(token);
    const cid = $('clientId').value.trim();
    if (!cid) return reject(new Error('클라이언트 ID를 먼저 넣어 주세요'));
    if (!window.google?.accounts?.oauth2) return reject(new Error('Google 로그인 스크립트를 불러오지 못했어요'));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cid, scope: SCOPE,
      callback: r => { if (r.error) return reject(new Error(r.error)); token = r.access_token; tokenExp = Date.now() + r.expires_in * 1000; L('drive-token'); resolve(token); },
      error_callback: e => reject(new Error(e.type || 'popup error')),
    });
    tokenClient.requestAccessToken({ prompt: token ? '' : (interactive ? 'consent' : '') });
  });
}
async function api(url, opts = {}) {
  const t = await getToken();
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${t}`, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r;
}
async function folderId() {
  const cached = localStorage.getItem('ll-folder');
  const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const r = await (await api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`)).json();
  if (r.files.length) { localStorage.setItem('ll-folder', r.files[0].id); return r.files[0].id; }
  if (cached) localStorage.removeItem('ll-folder');
  const c = await (await api('https://www.googleapis.com/drive/v3/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json();
  localStorage.setItem('ll-folder', c.id);
  return c.id;
}
async function uploadSmall(name, mime, content, parent) {
  const meta = { name, parents: [parent] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  form.append('file', new Blob([content], { type: mime }));
  return (await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name', { method: 'POST', body: form })).json();
}
async function uploadLarge(name, blob, parent) {
  const init = await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name', {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' },
    body: JSON.stringify({ name, parents: [parent] }),
  });
  const loc = init.headers.get('Location');
  if (!loc) throw new Error('업로드 주소를 받지 못했어요');
  const r = await fetch(loc, { method: 'PUT', body: blob });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}
const guard = fn => async () => { try { await fn(); } catch (e) { status('오류: ' + e.message); L('drive-error', { err: String(e.message).slice(0, 200) }); } };

$('btnSignIn').onclick = guard(async () => { await getToken(true); status('로그인됨'); });
$('btnPing').onclick = guard(async () => {
  const p = await folderId();
  const at = new Date().toISOString();
  const f = await uploadSmall(`ping-${DEVICE}-${at.replace(/[:.]/g, '-')}.json`, 'application/json', JSON.stringify({ device: DEVICE, at, ua: navigator.userAgent }), p);
  status(`올림: ${f.name}`); L('drive-ping', { name: f.name });
  await listFiles();
});
$('btnUploadAudio').onclick = guard(async () => {
  if (!audioBlob) throw new Error('먼저 오디오를 열어 주세요');
  const p = await folderId();
  status(`올리는 중… ${(audioBlob.size / 1048576).toFixed(1)}MB`);
  const t0 = Date.now();
  const f = await uploadLarge(audioName, audioBlob, p);
  if (srtText) await uploadSmall(srtName || audioName.replace(/\.[^.]+$/, '') + '.srt', 'text/plain', srtText, p);
  status(`올림: ${f.name} (${((Date.now() - t0) / 1000).toFixed(1)}초)`); L('drive-upload', { name: f.name, ms: Date.now() - t0 });
  await listFiles();
});
async function listFiles() {
  const p = await folderId();
  const q = encodeURIComponent(`'${p}' in parents and trashed=false`);
  const r = await (await api(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&fields=files(id,name,size,createdTime,mimeType)`)).json();
  const ul = $('driveList'); ul.innerHTML = '';
  for (const f of r.files) {
    const li = document.createElement('li');
    li.textContent = `${f.name} · ${f.size ? (f.size / 1048576).toFixed(1) + 'MB · ' : ''}${new Date(f.createdTime).toLocaleString()}`;
    if (/^audio|^video|webm|ogg/.test(f.mimeType || '')) {
      const b = document.createElement('button'); b.textContent = '열기';
      b.onclick = guard(() => openFromDrive(f, r.files)); li.append(b);
    }
    ul.append(li);
  }
  status(`Drive에서 ${r.files.length}개 파일을 봤어요 (${DEVICE})`);
  L('drive-list', { n: r.files.length });
}
async function openFromDrive(f, all) {
  status(`받는 중… ${f.name}`);
  const t0 = Date.now();
  const blob = await (await api(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`)).blob();
  const base = f.name.replace(/\.[^.]+$/, '');
  const srt = all.find(x => x.name === base + '.srt');
  srtText = srt ? await (await api(`https://www.googleapis.com/drive/v3/files/${srt.id}?alt=media`)).text() : '';
  srtName = srt ? srt.name : '';
  cues = [];
  loadAudio(blob, f.name);
  status(`받음: ${f.name} (${((Date.now() - t0) / 1000).toFixed(1)}초)${srt ? ' + 자막' : ''}`);
  L('drive-open', { name: f.name, ms: Date.now() - t0, srt: !!srt });
}
$('btnList').onclick = guard(listFiles);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
