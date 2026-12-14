// Listening Lab: study screen on PC, listening screen on the phone, synced through Google Drive.
import { parseCues, buildSentences, sentenceAt, fmtT } from './srt.js';
import { lessons, media, saveSoon, settings } from './store.js';
import * as drive from './drive.js';
import { syncAll, merge, isSyncing } from './sync.js';
import { reviewPrompt, checkPrompt, askJSON, translatePrompt, namesPrompt, explainPrompt, cleanX, GEMINI_MODELS, provider } from './ai.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const videoEl = $('#vid'), audioEl = $('#aud');
let vid = videoEl;   // <audio> for audio lessons so Android keeps playing with the screen off
const MEDIA_KEEP_MAX = 400 * 1024 * 1024;   // keep media in this browser up to 400MB

const S = { list: [], L: null, cur: -1, pick: '', repeat: false, a: null, b: null, tr: null, jumpedAt: 0 };

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms); }
let keyHinted = false;
function keyHint(force) { status('Gemini 키 필요'); if (force || !keyHinted) toast('설정(⚙︎)에서 Gemini API 키를 넣으면 해석과 설명이 만들어져요.', 3500); keyHinted = true; }
function status(msg) { $('#aiStatus').textContent = msg || ''; }
const sents = () => S.L?.sents || [];
const visible = s => !s.nm || $('#showNm').checked;
const onlyStar = () => $('#onlyStar').checked;
const spkName = spk => (spk && S.L?.names?.[spk]) || spk || '';

/* ---------------- lessons ---------------- */
async function refreshList(selectId) {
  S.list = (await lessons.all()).sort((x, y) => y.created - x.created);
  const sel = $('#lessonSel');
  sel.innerHTML = (S.list.length ? S.list.map(l => `<option value="${esc(l.id)}">${esc(l.title)}</option>`).join('') : '<option value="">레슨 없음</option>')
    + (S.list.length ? '<option disabled>──────────</option><option value="__manage">레슨 관리…</option>' : '');
  sel.value = selectId || S.L?.id || (S.list[0]?.id ?? '');
}
async function openLesson(id) {
  if (S.L) { if (vid.src) setPos(); await lessons.put(S.L); const k = S.list.findIndex(l => l.id === S.L.id); if (k >= 0) S.list[k] = S.L; }
  const L = await lessons.get(id);
  if (!L) return;
  L.stars ||= {}; L.notes ||= []; L.names ||= {}; L.unstars ||= {}; L.delNotes ||= {};
  S.L = L; S.cur = -1; S.repeat = false; S.a = S.b = null; S.pick = '';
  settings.set('lastLesson', id);
  $('#empty').hidden = true; $('#study').hidden = false;
  $('#artTitle').textContent = L.title;
  $('#mediaBox').classList.toggle('audio', L.kind === 'audio');
  for (const el of [videoEl, audioEl]) { el.pause(); if (el.src) URL.revokeObjectURL(el.src); el.removeAttribute('src'); }
  vid = L.kind === 'audio' ? audioEl : videoEl;
  renderLines(); $('#lines').scrollTop = 0; select(Math.max(0, sentenceAt(L.sents, L.pos || 0)), { scroll: true });
  updateCtrl(); reviewBadge();
  let blob = await media.get(id);
  if (!blob && L.drive?.media) blob = await fetchMedia(L);
  if (S.L !== L) return;
  $('#bRelink').hidden = !!blob || !!L.drive?.media;
  if (blob) { vid.src = URL.createObjectURL(blob); vid.addEventListener('loadedmetadata', () => { if (L.pos) vid.currentTime = L.pos; }, { once: true }); }
  vid.playbackRate = Number($('#rateSel').value);
  if (L.sents.some(s => !s.ko && !s.nm) && (!L.drive || settings.get('geminiKey', '') || provider() === 'claude')) translateAll();
  setTimeout(explainStarred, 2500);
}
async function fetchMedia(L) {
  if (!drive.signedIn()) { status('오디오는 구름 버튼으로 동기화하면 받아요'); return null; }
  try {
    status('오디오 받는 중… 0%');
    const blob = await drive.getBlob(L.drive.media, L.drive.mediaSize, p => status(`오디오 받는 중… ${Math.round(p * 100)}%`));
    await media.put(L.id, blob); status('');
    return blob;
  } catch (e) { status(''); toast('오디오를 받지 못했어요: ' + e.message, 4000); return null; }
}
/* mark a lesson as edited: save locally and push to Drive soon */
function touch(L) { L.upd = Date.now(); saveSoon(L); schedulePush(); reviewBadge(); }
function setPos() { if (!S.L || !vid.src) return; const p = +vid.currentTime.toFixed(1); if (p !== S.L.pos) { S.L.pos = p; S.L.posAt = Date.now(); } }

async function importFiles(mediaFile, srtFile, title) {
  if (!srtFile) return toast('자막(srt) 파일을 골라 주세요.');
  if (S.L) await lessons.put(S.L);
  const cues = parseCues(await srtFile.text());
  if (!cues.length) return toast('자막에서 문장을 찾지 못했어요. srt 파일이 맞는지 확인해 주세요.');
  const base = (mediaFile || srtFile).name.replace(/\.[^.]+$/, '');
  const isAudio = mediaFile ? (/^audio\//.test(mediaFile.type) || /\.(webm|opus|ogg|m4a|mp3|wav|aac|flac)$/i.test(mediaFile.name)) : true;
  const L = {
    id: uid(), title: (title || base.replace(/\s*\[[\w-]{11}\]$/, '')).trim(), created: Date.now(), kind: isAudio ? 'audio' : 'video',
    mediaName: mediaFile?.name || '', mediaSize: mediaFile?.size || 0,
    sents: buildSentences(cues), names: {}, notes: [], stars: {}, pos: 0,
  };
  await lessons.put(L);
  if (mediaFile) {
    if (mediaFile.size <= MEDIA_KEEP_MAX) await media.put(L.id, mediaFile);
    else { S.tmpMedia = { id: L.id, file: mediaFile }; }
  }
  await refreshList(L.id);
  await openLesson(L.id);
  if (S.tmpMedia?.id === L.id) { vid.src = URL.createObjectURL(S.tmpMedia.file); $('#bRelink').hidden = true; }
  const spk = new Set(L.sents.map(s => s.spk).filter(Boolean));
  toast(`문장 ${L.sents.filter(s => !s.nm).length}개${spk.size ? `, 화자 ${spk.size}명` : ''}을 불러왔어요.`);
  schedulePush();
  if (spk.size > 1) guessNames(true);
}

/* ---------------- script list ---------------- */
function renderLines() {
  const L = S.L; if (!L) return;
  let prevSpk = null;
  $('#lines').innerHTML = L.sents.map((s, i) => {
    if (!visible(s) || (onlyStar() && !L.stars?.[s.id])) return '';
    const first = s.spk && s.spk !== prevSpk; prevSpk = s.spk || prevSpk;
    const star = L.stars?.[s.id] ? '<span class="st">★</span>' : '';
    return `<li data-i="${i}" class="${s.nm ? 'nm' : ''}${first ? ' spk-start' : ''}"><span class="t">${fmtT(s.t0)}</span><span class="en">${star}${first ? `<span class="w">${esc(spkName(s.spk))} · </span>` : ''}${esc(s.en)}</span>${s.ko ? `<span class="k">${esc(s.ko)}</span>` : ''}</li>`;
  }).join('');
  markCur(false);
  trInfo();
}
function markCur(scroll = true) {
  document.querySelectorAll('#lines li.cur').forEach(e => e.classList.remove('cur'));
  const el = document.querySelector(`#lines li[data-i="${S.cur}"]`);
  if (!el) return;
  el.classList.add('cur');
  if (scroll) { const box = $('#lines'); const r = el.getBoundingClientRect(), b = box.getBoundingClientRect(); if (r.top < b.top + 40 || r.bottom > b.bottom - 40) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}
$('#lines').addEventListener('click', e => {
  const li = e.target.closest('li[data-i]'); if (!li) return;
  const i = +li.dataset.i; select(i); seekTo(sents()[i].t0, i); S.a = S.b = null; updateCtrl();
});
$('#showNm').addEventListener('change', renderLines);
$('#onlyStar').addEventListener('change', () => { renderLines(); setTab($('#onlyStar').checked ? 'star' : (S.tab === 'star' ? 'script' : S.tab)); });
/* phone: one screen with tabs (current sentence / script / starred) */
function setTab(t) {
  S.tab = t; document.body.dataset.tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  const star = t === 'star'; if ($('#onlyStar').checked !== star && t !== 'card') { $('#onlyStar').checked = star; renderLines(); }
  if (t !== 'card') markCur(true);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
setTab('card');

function select(i, { scroll = true } = {}) {
  const ss = sents(); if (i < 0 || i >= ss.length) return;
  if (i !== S.cur) { S.pick = ''; S.reveal = false; }
  S.cur = i; markCur(scroll); renderCard(); mediaMeta();
}

/* ---------------- card ---------------- */
const xEsc = s => esc(String(s || ''));
const skel = s => xEsc(s).replace(/\(([^()]*)\)/g, '<span class="ins">($1)</span>').replace(/\[([^\[\]]*)\]/g, '<b class="dw">[$1]</b>');
function xpHTML(n) {
  const x = n.x; if (!x) return '';
  if (n.kind === 'phrase') {
    let h = `<p class="xd"><b class="en">${xEsc(n.phrase)}</b>${xEsc(x.meaning)}</p>`;
    if (x.image.length) h += `<h4>1. 이미지로 이해하기</h4><ul>${x.image.map(v => `<li>${xEsc(v)}</li>`).join('')}</ul>`;
    if (x.here) h += `<h4>2. 이 문장에서의 뜻</h4><p>${xEsc(x.here)}</p>`;
    if (x.patterns.length) h += `<h4>3. 응용 패턴</h4><ul class="pt">${x.patterns.map(v => `<li><b class="en">${xEsc(v.e)}</b> ${xEsc(v.k)}${v.x ? `<div class="en">${xEsc(v.x)}</div><small>${xEsc(v.xk)}</small>` : ''}</li>`).join('')}</ul>`;
    if (x.uses.length) h += `<h4>자주 쓰는 상황</h4><ul class="pt">${x.uses.map(v => `<li>${xEsc(v.s)}<div class="en">${xEsc(v.x)}</div><small>${xEsc(v.xk)}</small></li>`).join('')}</ul>`;
    if (x.tip) h += `<p class="xn">💡 ${xEsc(x.tip)}</p>`;
    return h;
  }
  let h = x.diag ? `<p class="xd">${xEsc(x.diag)}</p>` : '';
  if (x.causes.length) h += `<h4>1. 왜 꼬여 들릴까</h4><ul>${x.causes.map(v => `<li><b>${xEsc(v.t)}</b> ${xEsc(v.d)}</li>`).join('')}</ul>`;
  if (x.skeleton || x.gist.length) h += `<h4>2. 끼어든 말 걷어내고 뼈대 보기</h4>${x.skeleton ? `<div class="sk en">${skel(x.skeleton)}</div>` : ''}${x.gist.map(v => `<div class="gs"><span>${xEsc(v[0])}</span>${xEsc(v[1])}</div>`).join('')}`;
  if (x.chunks.length) h += `<h4>3. 의미 덩어리별 직독직해</h4><div class="ck">${x.chunks.map(v => `<div class="en">${xEsc(v[0])}</div><div>${xEsc(v[1])}</div>`).join('')}</div>`;
  if (x.nuance) h += `<p class="xn">💡 ${xEsc(x.nuance)}</p>`;
  if (x.tip) h += `<p class="xt">🎧 ${xEsc(x.tip)}</p>`;
  return h;
}
function renderCard() {
  const s = sents()[S.cur], c = $('#card');
  if (!s) { c.innerHTML = '<p class="blank">문장을 고르면 여기에 해석과 설명이 나와요.</p>'; return; }
  const notes = (S.L.notes || []).filter(n => n.sid === s.id);
  const starred = !!S.L.stars?.[s.id];
  const ss = sents(); let pi = S.cur - 1, ni = S.cur + 1;
  while (pi >= 0 && !visible(ss[pi])) pi--; while (ni < ss.length && !visible(ss[ni])) ni++;
  c.classList.toggle('reveal', !!S.reveal);
  c.innerHTML = `${ss[pi] ? `<p class="ctx en" data-go="${pi}">${esc(ss[pi].en)}</p>` : ''}<div class="who">${s.spk ? `<span>${esc(spkName(s.spk))}</span>` : ''}<span>${fmtT(s.t0)}</span>${starred ? '<span class="star">★ 표시함</span>' : ''}${s.nm ? '<span>숨긴 줄</span>' : ''}</div>
    <p class="s-en en" id="sEn">${esc(s.en)}</p>
    <p class="s-ko" data-reveal="1">${s.ko ? esc(s.ko) : (S.tr ? '<span class="spin"></span> 해석 만드는 중' : '')}</p>
    <div class="acts">
      <button class="btn pri" id="bAsk" title="이해 안 됨 (M). 문장에서 드래그한 뒤 누르면 그 구절만 설명해요">${S.pick ? '❓ 구절 설명' : '❓ 이해 안 됨'}</button>
      <button class="btn${starred ? ' on' : ''}" id="bStar" title="문장 표시 (S)">★ 표시</button>
    </div>
    ${notes.slice().reverse().map(n => noteHTML(n)).join('')}${ss[ni] ? `<p class="ctx en next" data-go="${ni}">${esc(ss[ni].en)}</p>` : ''}`;
}
function xpWait(n) { const sec = Math.round((Date.now() - (n.t0 || Date.now())) / 1000); return `${sec}초째${n.msg ? ' · ' + esc(n.msg) : sec < 12 ? ' · 보통 10초 안팎' : ''}`; }
setInterval(() => { if (!xActive.size || !S.L) return; for (const el of document.querySelectorAll('#card small[data-t0]')) { const n = S.L.notes.find(x => x.state === 'guessing' && String(x.t0) === el.dataset.t0); if (n) el.innerHTML = xpWait(n); } }, 1000);
function noteHTML(n) {
  if (n.state === 'guessing' && !xActive.has(n.id)) { n.state = 'error'; n.err ||= '앱이 닫히거나 화면이 꺼져서 중단됐어요.'; }
  if (n.state === 'guessing') return `<div class="xp"><span class="spin"></span> ${n.kind === 'phrase' ? `<b class="en">${esc(n.phrase)}</b> 설명을 만드는 중…` : '문장을 풀어 보는 중…'} <small class="status" data-t0="${n.t0 || Date.now()}">${xpWait(n)}</small></div>`;
  if (n.state === 'error') return `<div class="xp"><span class="tag">${n.kind === 'phrase' ? '구절' : '문장 전체'}</span>설명을 만들지 못했어요.${n.err ? ` <small class="status">${esc(n.err)}</small>` : ''} <button class="lnk" data-retry="${n.id}">다시 시도</button> <button class="lnk" data-del="${n.id}">지우기</button></div>`;
  return `<div class="xp"><div><span class="tag">${n.kind === 'phrase' ? '구절' : '문장 전체'}</span>${n.why ? `<span class="gw">${esc(n.why)}</span>` : ''}</div>${xpHTML(n)}
    ${n.fb ? `<textarea id="fb_${n.id}" rows="2" placeholder="빗나간 점이나 더 궁금한 점 (예: 해석은 알겠는데 소리가 안 들렸어)"></textarea><div class="row"><button class="btn" data-fbx="${n.id}">취소</button><button class="btn pri" data-refine="${n.id}">이걸로 다시 설명</button></div>`
      : `<div class="row" style="justify-content:flex-start"><button class="lnk" data-fb="${n.id}">빗나갔어요 / 다시 물어보기</button><button class="lnk" data-del="${n.id}">지우기</button></div>`}</div>`;
}
$('#card').addEventListener('click', e => {
  if (e.target.closest('[data-reveal]')) { S.reveal = !S.reveal; $('#card').classList.toggle('reveal', S.reveal); return; }
  const go = e.target.closest('[data-go]'); if (go) { const i = +go.dataset.go; select(i); seekTo(sents()[i].t0 - 0.1, i); return; }
  const t = e.target.closest('button'); if (!t) return;
  const L = S.L, d = t.dataset;
  if (t.id === 'bAsk') return markHard();
  if (t.id === 'bStar') return toggleStar();
  const n = L.notes.find(x => x.id === (d.retry || d.del || d.fb || d.fbx || d.refine));
  if (!n) return;
  if (d.del) { L.notes = L.notes.filter(x => x !== n); (L.delNotes ||= {})[n.id] = Date.now(); touch(L); renderCard(); }
  else if (d.fb) { n.fb = true; renderCard(); $('#fb_' + n.id)?.focus(); }
  else if (d.fbx) { n.fb = false; renderCard(); }
  else if (d.retry) runExplain(n);
  else if (d.refine) { const q = $('#fb_' + n.id).value.trim(); if (!q) return; n.fb = false; runExplain(n, q); }
});
document.addEventListener('selectionchange', () => {
  const sel = getSelection(); const el = $('#sEn');
  if (!el || !sel.rangeCount) return;
  const txt = sel.toString().trim();
  const inside = el.contains(sel.anchorNode) && txt.length > 1 && txt.length < 120;
  const next = inside ? txt : '';
  if (next !== S.pick) { S.pick = next; const b = $('#bAsk'); if (b) b.textContent = S.pick ? '❓ 구절 설명' : '❓ 이해 안 됨'; }
});

/* ---------------- explain ---------------- */
function profile() { return settings.get('profile', []).slice(-14).map(p => `- "${p.phrase}" — ${p.why}`).join('\n'); }
function ctxLines(i, back, fwd) {
  const ss = sents(); const f = x => `${x.spk ? spkName(x.spk) + ': ' : ''}${x.en}`;
  return { before: ss.slice(Math.max(0, i - back), i).filter(x => !x.nm).map(f).join('\n'), after: ss.slice(i + 1, i + 1 + fwd).filter(x => !x.nm).map(f).join('\n') };
}
// widen a dragged selection to whole words ("hin applian" -> "within appliance")
function wordSpan(text, pick) {
  let a = text.indexOf(pick), b = a + pick.length; if (a < 0) return pick;
  const w = c => /[\w'’-]/.test(c || '');
  while (a > 0 && w(text[a - 1]) && w(text[a])) a--;
  while (b < text.length && w(text[b]) && w(text[b - 1])) b++;
  return text.slice(a, b).trim();
}
function markHard() {
  const s = sents()[S.cur]; if (!s) return;
  const focus = S.pick && s.en.includes(S.pick) ? wordSpan(s.en, S.pick) : '';
  S.pick = ''; try { getSelection().removeAllRanges(); } catch { }
  const kind = focus ? 'phrase' : 'sentence';
  const same = S.L.notes.filter(x => x.sid === s.id && x.kind === kind && (kind === 'sentence' || x.phrase.toLowerCase() === focus.toLowerCase()));
  if (same.some(x => x.state === 'done')) return toast('이미 설명이 있어요. 아래에서 확인하세요.');
  const busy = same.find(x => xActive.has(x.id));
  if (busy) { busy.auto = false; return toast('이미 풀어 보는 중이에요. 조금만 기다려 주세요.'); }
  const old = same.find(x => x.state === 'error' || x.state === 'guessing');
  if (old) { old.auto = false; return runExplain(old); }
  const n = { id: uid(), sid: s.id, kind, phrase: focus || s.en, created: Date.now(), state: 'guessing' };
  S.L.notes.push(n);
  runExplain(n);
}
const xActive = new Set();   // notes whose request is running right now (a 'guessing' note not in here was cut off)
function errText(e) {
  if (!e) return '';
  if (e.code === 'quota') return '무료 한도에 걸렸어요. 1분쯤 뒤에 다시 시도해 보세요(하루 한도는 오후 5시쯤 풀려요).';
  if (e.code === 'timeout') return 'Gemini 답이 너무 늦어요. 잠시 뒤 다시 시도해 보세요.';
  if (e.code === 'network') return '인터넷 연결을 확인해 주세요.';
  if (e.code === 'server') return 'Gemini 서버가 바빠요. 잠시 뒤 다시 시도해 보세요.';
  return e.message || '';
}
async function runExplain(n, feedback, auto) {
  const L = S.L; const i = L.sents.findIndex(x => x.id === n.sid); const s = L.sents[i];
  if (xActive.has(n.id)) return;
  xActive.add(n.id);
  n.state = 'guessing'; n.t0 = Date.now(); delete n.msg; delete n.err; renderCard();
  const c = ctxLines(i, 5, 3);
  const prompt = explainPrompt({ title: L.title, profile: profile(), before: c.before, after: c.after, sentence: s.en, spk: spkName(s.spk), ko: s.ko, focus: n.kind === 'phrase' ? n.phrase : '', feedback: feedback ? `${feedback}${n.why ? ` (earlier guess: ${n.why})` : ''}` : '' });
  try {
    const g = await askJSON(prompt, { manual: auto ? undefined : manualAsk, think: 'low', onStatus: m => { n.msg = m; if (L === S.L && !auto) renderCard(); status(m); } });
    const x = cleanX(g, n.kind);
    if (!x) throw new Error('empty');
    n.x = x; n.why = String(g.reason || n.why || ''); n.state = 'done'; n.at = Date.now(); delete n.msg;
    if (!L.stars[s.id]) { L.stars[s.id] = Date.now(); if (L === S.L) renderLines(); }
    if (n.why) { const p = settings.get('profile', []); p.push({ phrase: n.phrase.slice(0, 80), why: n.why, fb: !!feedback }); settings.set('profile', p.slice(-60)); }
  } catch (e) {
    xActive.delete(n.id);
    if (auto && n.auto) { L.notes = L.notes.filter(x => x !== n); if (L === S.L) renderCard(); throw e; }   // background: drop quietly, retry later
    n.state = 'error'; n.err = e.code === 'no_key' ? '설정에서 Gemini API 키를 넣어 주세요.' : e.message === 'cancel' ? '' : errText(e);
    if (e.code === 'no_key') keyHint(true);
  }
  xActive.delete(n.id);
  status('');
  touch(L);
  if (L === S.L) renderCard();
}
function toggleStar(fromEarbud) {
  const ss = sents(); let i = S.cur;
  if (fromEarbud && i > 0 && vid.currentTime - ss[i].t0 < 1.0 && Date.now() - S.jumpedAt > 3000) { i--; while (i > 0 && !visible(ss[i])) i--; }
  const s = ss[i]; if (!s) return;
  const on = !S.L.stars[s.id];
  if (on) S.L.stars[s.id] = Date.now(); else { delete S.L.stars[s.id]; (S.L.unstars ||= {})[s.id] = Date.now(); }
  if (fromEarbud) earcon(on ? 1 : 2);
  touch(S.L); renderLines(); renderCard();
  if (on) setTimeout(explainStarred, 1500);
}

/* ★ sentences get their explanation made in the background, so it is ready on the shuttle */
const canAuto = () => settings.get('autoExplain', true) && provider() === 'gemini' && !!settings.get('geminiKey', '') && navigator.onLine;
let xRunning = false;
async function explainStarred() {
  if (xRunning || !canAuto()) return;
  xRunning = true;
  try {
    for (;;) {
      const L = S.L; if (!L || !canAuto()) break;
      const todo = L.sents.filter(s => L.stars[s.id] && !L.notes.some(n => n.sid === s.id));
      if (!todo.length) break;
      const s = todo[0];
      status(`★ 문장 설명 미리 만드는 중 (남은 ${todo.length})`);
      const n = { id: uid(), sid: s.id, kind: 'sentence', phrase: s.en, created: Date.now(), state: 'guessing', auto: true };
      L.notes.push(n);
      try { await runExplain(n, '', true); } catch { break; }
    }
  } finally { xRunning = false; status(''); }
}

/* ---------------- translation ---------------- */
/* translation progress: Gemini first "thinks" (no output) and then streams lines quickly.
   We learn both times on this device (ll.trStats) so the wait before the first line also gets an estimate. */
function trStats() { return { wait: 45, per: 0.15, ...settings.get('trStats', {}) }; }
function trLearn(wait, per) {
  const o = trStats(), a = 0.5;
  if (wait > 0) o.wait = Math.round((o.wait * (1 - a) + wait * a) * 10) / 10;
  if (per > 0) o.per = Math.round((o.per * (1 - a) + per * a) * 1000) / 1000;
  settings.set('trStats', o);
}
function trEta(t) {
  const st = trStats(), now = Date.now();
  const bSize = t.bEnd - t.done, inBatch = Math.min(bSize, t.live || 0);
  const restLines = t.total - t.bEnd, restBatches = Math.ceil(restLines / t.batch);
  const later = restBatches * st.wait + restLines * st.per;
  let cur;
  if (!inBatch) cur = Math.max(st.wait - (now - t.bT0) / 1000, 3) + bSize * st.per;
  else cur = (bSize - inBatch) * st.per;
  return Math.max(1, Math.round(cur + later));
}
function trInfo() {
  const left = sents().filter(s => !s.ko && !s.nm).length;
  const el = $('#trInfo');
  if (S.tr) {
    const t = S.tr, n = Math.min(t.total, t.done + (t.live || 0)), sec = Math.round((Date.now() - t.t0) / 1000);
    const eta = trEta(t), pct = Math.min(99, Math.round(sec / (sec + eta) * 100));
    const phase = t.note ? esc(t.note) : (t.live ? `${n}/${t.total}문장 받는 중` : `Gemini가 읽고 정리하는 중 (문장 ${t.done + 1}~${t.bEnd})`);
    el.innerHTML = `<span class="spin"></span> 해석 ${pct}% · ${phase} · ${sec}초 지남 · 약 ${fmtSec(eta)} 남음<span class="trbar"><i style="width:${pct}%"></i></span>`;
    return;
  }
  else el.innerHTML = left ? `<button class="lnk" id="bTr">해석 없는 문장 ${left}개 번역</button>` : '';
  const b = $('#bTr'); if (b) b.onclick = () => translateAll();
}
function fmtSec(x) { return x < 60 ? `${x}초` : `${Math.floor(x / 60)}분 ${String(x % 60).padStart(2, '0')}초`; }
async function translateAll() {
  const L = S.L; if (!L || S.tr) return;
  const todo = L.sents.filter(s => !s.ko && !s.nm);
  if (!todo.length) return;
  const BATCH = provider() === 'claude' ? 400 : 60;
  S.tr = { done: 0, total: todo.length, t0: Date.now(), live: 0, batch: BATCH, bEnd: Math.min(todo.length, BATCH), bT0: Date.now() }; trInfo(); renderCard();
  const tick2 = setInterval(trInfo, 1000);
  try {
    for (let k = 0; k < todo.length; k += BATCH) {
      if (S.L !== L) break;
      const batch = todo.slice(k, k + BATCH);
      Object.assign(S.tr, { done: k, bEnd: k + batch.length, bT0: Date.now(), live: 0 });
      const at = L.sents.indexOf(batch[0]);
      const before = L.sents.slice(Math.max(0, at - 3), at).map(x => x.en).join(' ');
      let tFirst = 0, applied = new Set();
      const r = await askJSON(translatePrompt({ title: L.title, before, lines: batch.map(x => ({ id: x.id, en: x.en, spk: spkName(x.spk) })) }), {
        manual: manualAsk, think: 'minimal', timeout: 240,
        onStatus: m => { S.tr.note = m; S.tr.bT0 = Date.now(); trInfo(); },
        onPartial: txt => {
          if (!tFirst) tFirst = Date.now();
          S.tr.live = (txt.match(/"id"\s*:/g) || []).length; S.tr.note = '';
          // show finished lines right away
          for (const m of txt.matchAll(/\{[^{}]*"id"[^{}]*\}/g)) {
            try { const it = JSON.parse(m[0]); const s = L.sents.find(x => x.id === String(it.id)); if (s && !applied.has(s.id) && (it.ko || it.junk)) { applied.add(s.id); if (it.junk) s.nm = true; else s.ko = String(it.ko); } } catch { }
          }
          if (applied.size && S.L === L && (!S.tr.drawn || Date.now() - S.tr.drawn > 700)) { S.tr.drawn = Date.now(); renderLines(); renderCard(); }
        },
      });
      const tEnd = Date.now();
      if (tFirst) trLearn((tFirst - S.tr.bT0) / 1000, (tEnd - tFirst) / 1000 / batch.length);
      S.tr.live = 0;
      // Gemini sometimes returns a bare array instead of {items:[...]}
      const items = Array.isArray(r) ? r : (r?.items || r?.lines || []);
      let got = 0;
      for (const it of items) {
        const s = L.sents.find(x => x.id === String(it?.id ?? '')); if (!s) continue;
        if (it.junk) { s.nm = true; got++; } else if (it.ko) { s.ko = String(it.ko); got++; }
      }
      if (!got) throw new Error('해석 응답을 읽지 못했어요. 잠시 뒤 다시 눌러 주세요.');
      S.tr.done = Math.min(todo.length, k + BATCH);
      touch(L); renderLines(); renderCard();
    }
  } catch (e) { if (e.code === 'no_key') keyHint(); else if (e.message !== 'cancel') toast(e.message || '해석을 만들지 못했어요.', 4000); }
  clearInterval(tick2); S.tr = null; status(''); trInfo(); if (S.L === L) { renderLines(); renderCard(); }
}

/* ---------------- speaker names ---------------- */
async function guessNames(auto) {
  const L = S.L; if (!L) return;
  const spks = [...new Set(L.sents.map(s => s.spk).filter(Boolean))];
  if (!spks.length) { if (!auto) toast('이 자막에는 화자 표시가 없어요.'); return; }
  if ((auto && spks.length < 2) || (auto && Object.keys(L.names).length)) return;
  if (auto && provider() === 'claude') return;   // don't pop a copy-paste dialog unasked
  const lines = L.sents.filter(s => s.spk && !s.nm).slice(0, 160).map(s => `${s.spk}: ${s.en}`);
  try {
    const r = await askJSON(namesPrompt({ title: L.title, lines }), { manual: auto ? undefined : manualAsk, onStatus: status, think: 'low', timeout: 120 });
    for (const [k, v] of Object.entries(r?.names || r || {})) if (spks.includes(k) && v) L.names[k] = String(v).slice(0, 24);
    touch(L); renderLines(); renderCard();
    if (!auto) fillNames();
  } catch (e) { if (e.code === 'no_key') { if (!auto) keyHint(true); } else if (!auto && e.message !== 'cancel') toast(e.message); }
  status('');
}
function fillNames() {
  const L = S.L; const spks = [...new Set(L.sents.map(s => s.spk).filter(Boolean))];
  $('#namesBox').innerHTML = spks.length ? spks.map(k => {
    const ex = L.sents.find(s => s.spk === k && s.en.split(' ').length >= 6);
    return `<div class="nr"><span>${esc(k)}</span><input data-spk="${esc(k)}" value="${esc(L.names[k] || '')}" placeholder="이름 또는 역할"><small class="en">${esc(ex?.en || '')}</small></div>`;
  }).join('') : '<p class="hint">이 자막에는 화자 표시가 없어요. 변환기는 화자 구분을 켜서 자막을 만들어요.</p>';
}
$('#bNames').onclick = () => { if (!S.L) return; fillNames(); $('#dNames').showModal(); };
$('#bGuessNames').onclick = () => guessNames(false);
$('#dNames').addEventListener('close', () => {
  if ($('#dNames').returnValue !== 'ok') return;
  document.querySelectorAll('#namesBox input').forEach(i => { const v = i.value.trim().slice(0, 24); if (v) S.L.names[i.dataset.spk] = v; else delete S.L.names[i.dataset.spk]; });
  touch(S.L); renderLines(); renderCard();
});

/* ---------------- Claude copy-paste ---------------- */
function manualAsk(prompt, why) {
  return new Promise((resolve, reject) => {
    const d = $('#dManual');
    $('#mWhy').textContent = why ? `${why} 이번 요청은 Claude로 만들 수 있어요.` : '설정에서 Claude 복사·붙여넣기를 골랐어요.';
    $('#mPrompt').value = prompt; $('#mAnswer').value = '';
    d.returnValue = '';
    d.showModal();
    d.addEventListener('close', () => { const v = $('#mAnswer').value.trim(); if (d.returnValue === 'ok' && v) resolve(v); else reject(new Error('cancel')); }, { once: true });
  });
}
$('#bCopyPrompt').onclick = async () => { try { await navigator.clipboard.writeText($('#mPrompt').value); toast('복사했어요. Claude 대화창에 붙여넣으세요.'); } catch { $('#mPrompt').select(); } };

/* ---------------- playback ---------------- */
function seekTo(t, lock) { S.jumpedAt = Date.now(); S.lock = lock ?? null; if (!vid.src) return; vid.currentTime = Math.max(0, Math.min(t, (vid.duration || t) - 0.05)); }
function playPause() { if (!vid.src) return toast('먼저 오디오나 영상 파일을 열어 주세요.'); vid.paused ? vid.play().catch(() => { }) : vid.pause(); }
const step = () => Number($('#stepSel').value);
function back() { seekTo(vid.currentTime - step()); }
function fwd() { seekTo(vid.currentTime + step()); }
function stepSentence(d) {
  const ss = sents(); let i = S.cur + d;
  while (i >= 0 && i < ss.length && !visible(ss[i])) i += d;
  if (i < 0 || i >= ss.length) return;
  // "previous" while well into the current sentence restarts it first
  if (d < 0 && vid.currentTime - ss[S.cur].t0 > 1.5) i = S.cur;
  select(i); seekTo(ss[i].t0 - 0.1, i);
  if (S.a != null && !S.repeat) { S.a = S.b = null; updateCtrl(); }
}
function toggleRepeat() {
  const ss = sents(); if (!ss.length) return;
  S.repeat = !S.repeat; S.a = S.b = null;
  // pressed right after a new sentence began on its own (not after a jump): repeat the one just heard
  if (S.repeat && S.cur > 0 && vid.currentTime - ss[S.cur].t0 < 1.0 && Date.now() - S.jumpedAt > 3000) {
    let j = S.cur - 1; while (j > 0 && !visible(ss[j])) j--;
    if (visible(ss[j])) { select(j); seekTo(ss[j].t0 - 0.1, j); }
  }
  updateCtrl();
  if (S.repeat && vid.paused && vid.src) vid.play().catch(() => { });
}
function setA() { S.repeat = false; S.a = vid.currentTime; if (S.b != null && S.b <= S.a) S.b = null; updateCtrl(); }
function setB() {
  if (S.a == null) S.a = Math.max(0, vid.currentTime - step());
  if (vid.currentTime <= S.a + 0.3) return toast('끝점은 시작점보다 뒤여야 해요.');
  S.b = vid.currentTime; S.repeat = false; seekTo(S.a); vid.play().catch(() => { }); updateCtrl();
}
function clearAB() { S.a = S.b = null; updateCtrl(); }
function updateCtrl() {
  $('#bRepeat').classList.toggle('on', S.repeat);
  $('#bA').classList.toggle('on', S.a != null); $('#bB').classList.toggle('on', S.b != null);
  $('#abInfo').textContent = S.a != null ? `${fmtT(S.a)} – ${S.b != null ? fmtT(S.b) : '…'}` : '';
  $('#bA').title = S.a != null && S.b != null ? '구간 반복 해제 (A 또는 Esc)' : '구간 시작 (A)';
}
function tick() {
  const L = S.L; if (!L || !vid.src) return;
  const t = vid.currentTime, ss = L.sents;
  if (S.clipEnd != null) { if (t >= S.clipEnd || vid.paused) { if (!vid.paused) vid.pause(); S.clipEnd = null; } return; }
  if (S.repeat && S.cur >= 0) { const s = ss[S.cur]; if (t >= s.t1 + 0.15 || t < s.t0 - 0.6) { vid.currentTime = Math.max(0, s.t0 - 0.1); return; } }
  else if (S.a != null && S.b != null && t >= S.b) { vid.currentTime = S.a; return; }
  if (!S.repeat) {
    let i = sentenceAt(ss, t);
    // after a jump we start 0.1s before the sentence; keep it selected instead of falling back to the previous one
    if (S.lock != null) { const k = ss[S.lock]; if (k && t >= k.t0 - 0.6 && t < k.t1) i = S.lock; else if (Date.now() - S.jumpedAt > 400) S.lock = null; }
    if (i !== S.cur) select(i);
  }
  if (document.visibilityState === 'visible') {
    $('#tCur').textContent = fmtT(t); $('#tDur').textContent = fmtT(vid.duration);
    if (!seeking) $('#seek').value = vid.duration ? Math.round(t / vid.duration * 1000) : 0;
  }
  if (!vid.paused && Math.abs((L.pos || 0) - t) > 5) { setPos(); saveSoon(L, 2000); }
}
setInterval(tick, 80);
for (const el of [videoEl, audioEl]) {
el.addEventListener('timeupdate', () => el === vid && tick());
el.addEventListener('play', () => { $('#bPlay').textContent = '❚❚'; $('#bPlay').title = '일시정지 (Space)'; $('#bPlay').setAttribute('aria-label', '일시정지'); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
el.addEventListener('pause', () => { $('#bPlay').textContent = '▶'; $('#bPlay').title = '재생 (Space)'; $('#bPlay').setAttribute('aria-label', '재생'); if (S.L && el === vid) { setPos(); saveSoon(S.L, 300); schedulePush(true); } if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; });
}
let seeking = false;
$('#seek').addEventListener('input', () => { seeking = true; if (vid.duration) { const t = $('#seek').value / 1000 * vid.duration; $('#tCur').textContent = fmtT(t); } });
$('#seek').addEventListener('change', () => { seeking = false; if (vid.duration) seekTo($('#seek').value / 1000 * vid.duration); });
$('#rateSel').addEventListener('change', () => { vid.playbackRate = Number($('#rateSel').value); settings.set('rate', $('#rateSel').value); });
$('#stepSel').addEventListener('change', () => settings.set('step', $('#stepSel').value));
$('#rateSel').value = settings.get('rate', '1'); $('#stepSel').value = settings.get('step', '2');

$('#bPlay').onclick = playPause; $('#bBack').onclick = back; $('#bFwd').onclick = fwd;
$('#bPrev').onclick = () => stepSentence(-1); $('#bNext').onclick = () => stepSentence(1);
$('#bRepeat').onclick = toggleRepeat;
$('#bA').onclick = () => S.a != null && S.b != null ? clearAB() : setA();
$('#bB').onclick = setB;
$('#bRelink').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'audio/*,video/*'; i.onchange = async () => { const f = i.files[0]; if (!f) return; vid.src = URL.createObjectURL(f); $('#bRelink').hidden = true; if (f.size <= MEDIA_KEEP_MAX) await media.put(S.L.id, f); }; i.click(); };

document.addEventListener('keydown', e => {
  if (!S.L || e.target.closest('input, textarea, select, dialog')) return;
  const k = e.key;
  if (k === ' ') { e.preventDefault(); playPause(); }
  else if (k === 'ArrowLeft') { e.preventDefault(); back(); }
  else if (k === 'ArrowRight') { e.preventDefault(); fwd(); }
  else if (k === 'ArrowUp') { e.preventDefault(); stepSentence(-1); }
  else if (k === 'ArrowDown') { e.preventDefault(); stepSentence(1); }
  else if (k === 'r' || k === 'R') toggleRepeat();
  else if (k === 'm' || k === 'M') markHard();
  else if (k === 's' || k === 'S') toggleStar();
  else if (k === 'a' || k === 'A') setA();
  else if (k === 'b' || k === 'B') setB();
  else if (k === 'Escape') clearAB();
});

/* earbuds / lock screen (Buds3 Pro: double pinch = repeat on/off, triple = mark) */
function mediaMeta() {
  if (!('mediaSession' in navigator) || !S.L) return;
  const s = sents()[S.cur];
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: s ? s.en.slice(0, 90) : S.L.title, artist: `${S.repeat ? '🔁 ' : ''}${s && S.L.stars[s.id] ? '★ ' : ''}${s ? spkName(s.spk) : ''}`, album: S.L.title }); } catch { }
}
if ('mediaSession' in navigator) {
  const h = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { } };
  h('play', () => vid.play()); h('pause', () => vid.pause());
  h('nexttrack', () => { toggleRepeat(); earcon(S.repeat ? 1 : 2); mediaMeta(); });
  h('previoustrack', () => { toggleStar(true); mediaMeta(); });
  h('seekbackward', () => back()); h('seekforward', () => fwd());
  h('seekto', d => seekTo(d.seekTime));
}

/* ---------------- import UI ---------------- */
const IS_PHONE = /Android|iPhone|iPad/i.test(navigator.userAgent);
function openImport() {
  $('#fMedia').value = ''; $('#fSrt').value = ''; $('#fTitle').value = ''; $('#fYt').value = '';
  $('#fYt').disabled = IS_PHONE;
  $('#ytHint').textContent = IS_PHONE ? '유튜브 링크 가져오기는 PC에서 해 주세요. PC에서 만든 레슨은 Drive 동기화로 폰에 와요.' : '링크를 넣으면 이 PC의 변환 서버가 오디오를 받고 자막(화자 구분)을 만들어 바로 가져와요. 아래 파일 칸은 비워 두세요.';
  $('#dImport').showModal();
}
$('#bImport').onclick = openImport; $('#bImport2').onclick = openImport;
$('#fMedia').setAttribute('multiple', '');
$('#fMedia').addEventListener('change', () => {
  // allow picking both files in the first box
  const fs = [...$('#fMedia').files]; const srt = fs.find(f => /\.(srt|vtt)$/i.test(f.name));
  if (srt) { const dt = new DataTransfer(); dt.items.add(srt); $('#fSrt').files = dt.files; }
  const m = fs.find(f => !/\.(srt|vtt)$/i.test(f.name));
  if (m) { const dt = new DataTransfer(); dt.items.add(m); $('#fMedia').files = dt.files; }
  else $('#fMedia').value = '';
});
$('#dImport').addEventListener('close', () => {
  if ($('#dImport').returnValue !== 'ok') return;
  const yt = $('#fYt').value.trim();
  if (yt) return ytImport(yt, $('#fTitle').value.trim());
  importFiles($('#fMedia').files[0], $('#fSrt').files[0], $('#fTitle').value).catch(e => toast('가져오지 못했어요: ' + e.message));
});
// drag both files onto the window
document.addEventListener('dragover', e => { e.preventDefault(); $('#drop')?.classList.add('over'); });
document.addEventListener('dragleave', () => $('#drop')?.classList.remove('over'));
document.addEventListener('drop', e => {
  e.preventDefault(); $('#drop')?.classList.remove('over');
  const fs = [...e.dataTransfer.files];
  const srt = fs.find(f => /\.(srt|vtt)$/i.test(f.name)), m = fs.find(f => !/\.(srt|vtt)$/i.test(f.name));
  if (!srt) return toast('자막(srt) 파일도 함께 끌어다 놓아 주세요.');
  importFiles(m, srt, '').catch(err => toast('가져오지 못했어요: ' + err.message));
});
$('#lessonSel').addEventListener('change', () => {
  const id = $('#lessonSel').value;
  if (id === '__manage') { $('#lessonSel').value = S.L?.id || ''; return openManager(); }
  if (id) { vid.pause(); openLesson(id); }
});

/* ---------------- YouTube via the local PC server (tools/converter/server.ps1) ---------------- */
const LOCAL = 'http://127.0.0.1:8790';
let jobT = null;
function jobUI(st) {
  const box = $('#job'); box.hidden = false; box.classList.toggle('err', st.state === 'error'); box.classList.remove('busy');
  $('#jobTitle').textContent = st.title || '유튜브 가져오기';
  $('#jobPct').textContent = st.state === 'error' ? '실패' : `${Math.round(st.pct)}%`;
  $('#jobBar').style.width = `${st.state === 'error' ? 100 : st.pct}%`;
  $('#jobMsg').textContent = st.msg || '';
}
$('#jobHide').onclick = () => { $('#job').hidden = true; };
async function ytImport(url, title) {
  if (!/^https:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//.test(url)) return toast('유튜브 링크가 아닌 것 같아요.');
  // tidy share links: youtu.be/ID?si=… , /shorts/ID, &t=…  ->  watch?v=ID
  const vid11 = (url.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})/) || [])[1];
  if (vid11) url = `https://www.youtube.com/watch?v=${vid11}`;
  jobUI({ pct: 0, msg: 'PC 변환 서버에 연결하는 중…', title: '유튜브 가져오기' });
  try { const r = await fetch(LOCAL + '/ping'); if (!r.ok) throw 0; }
  catch { jobUI({ state: 'error', pct: 0, title: '유튜브 가져오기', msg: 'PC 변환 서버가 꺼져 있어요. ListeningLab\\converter의 "리스닝랩_서버.bat"을 실행한 뒤 다시 해 주세요. Chrome이 "로컬 네트워크 접근"을 물으면 허용해 주세요.' }); return; }
  try {
    const r = await fetch(LOCAL + '/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
    settings.set('ytJob', { id: j.id, title }); S.jobMax = 0;
    pollJob();
  } catch (e) { jobUI({ state: 'error', pct: 0, msg: '변환을 시작하지 못했어요: ' + e.message }); }
}
function overall(st) {
  if (st.state === 'done') return 100;
  if (st.stage === 'download') return st.pct ? st.pct * 0.3 : Math.min(28, (st.elapsed || 0) * 0.8);
  if (st.stage === 'compress') return 32;
  if (st.stage === 'transcribe') { const est = Math.max(20, (st.dur || 300) * 0.2); return 35 + Math.min(62, (st.stageSince || 0) / est * 62); }
  return 2;
}
async function pollJob() {
  clearTimeout(jobT);
  const job = settings.get('ytJob', null); if (!job) return;
  let st;
  try { const r = await fetch(`${LOCAL}/jobs/${job.id}`); if (r.status === 404) { settings.set('ytJob', null); $('#job').hidden = true; return; } st = await r.json(); }
  catch { jobUI({ state: 'error', pct: 0, msg: 'PC 변환 서버와 연결이 끊겼어요. 서버를 다시 켜면 이어서 확인해요.' }); jobT = setTimeout(pollJob, 5000); return; }
  const el = `${Math.floor((st.elapsed || 0) / 60)}분 ${(st.elapsed || 0) % 60}초`;
  const msg = st.stage === 'download' ? `유튜브 오디오 받는 중 · ${el} 경과` : st.stage === 'compress' ? '오디오 압축 중' : st.stage === 'transcribe' ? `자막 만드는 중 (Vibe, 화자 구분) · ${Math.floor((st.stageSince || 0) / 60)}분 ${(st.stageSince || 0) % 60}초 경과` : (st.msg || '준비 중 (처음엔 yt-dlp를 내려받아요)');
  if (st.state === 'error') { settings.set('ytJob', null); jobUI({ state: 'error', pct: 0, msg: '변환 실패: ' + st.msg }); return; }
  if (st.state === 'done') {
    jobUI({ pct: 100, msg: '레슨으로 가져오는 중…' });
    try {
      const [a, sr] = await Promise.all([fetch(`${LOCAL}/file?name=${encodeURIComponent(st.audio)}`), fetch(`${LOCAL}/file?name=${encodeURIComponent(st.srt)}`)]);
      if (!a.ok || !sr.ok) throw new Error('결과 파일을 받지 못했어요.');
      const audio = new File([await a.blob()], st.audio, { type: 'audio/webm' });
      const srt = new File([await sr.text()], st.srt, { type: 'text/plain' });
      settings.set('ytJob', null);
      await importFiles(audio, srt, job.title || '');
      jobUI({ pct: 100, msg: '완료! 레슨을 열었어요.' }); setTimeout(() => { $('#job').hidden = true; }, 4000);
    } catch (e) { jobUI({ state: 'error', pct: 100, msg: e.message }); }
    return;
  }
  S.jobMax = Math.max(S.jobMax || 0, overall(st));   // never move the bar backwards
  jobUI({ pct: S.jobMax, msg }); $('#job').classList.add('busy');
  jobT = setTimeout(pollJob, 1500);
}

/* ---------------- settings ---------------- */
$('#sModel').innerHTML = GEMINI_MODELS.map(m => `<option>${m}</option>`).join('');
$('#bSettings').onclick = () => {
  document.querySelectorAll('input[name=prov]').forEach(r => r.checked = r.value === provider());
  $('#sKey').value = settings.get('geminiKey', '');
  $('#sModel').value = settings.get('geminiModel', GEMINI_MODELS[0]);
  $('#sAutoX').checked = settings.get('autoExplain', true);
  const lm = settings.get('lastModel', ''); $('#sLast').textContent = lm ? `마지막으로 쓴 모델: ${lm}` : '';
  $('#dSettings').showModal();
};
function saveSettingsForm() {
  const p = document.querySelector('input[name=prov]:checked'); if (p) settings.set('provider', p.value);
  settings.set('geminiKey', $('#sKey').value.trim());
  settings.set('geminiModel', $('#sModel').value);
  settings.set('autoExplain', $('#sAutoX').checked);
  if (settings.get('geminiKey', '')) status('');
}
$('#dSettings').addEventListener('close', saveSettingsForm);
$('#bTestKey').onclick = async () => {
  saveSettingsForm();
  const b = $('#bTestKey'); b.disabled = true; b.textContent = '시험 중…';
  try {
    const r = await askJSON('Translate "Let\'s circle back on this next week." into natural Korean. Return JSON only: {"ko":"..."}', { onStatus: m => $('#sLast').textContent = m });
    $('#sLast').textContent = `성공 (${settings.get('lastModel', '')}): ${r.ko || JSON.stringify(r)}`;
  } catch (e) { $('#sLast').textContent = '실패: ' + e.message; }
  b.disabled = false; b.textContent = '키 시험';
};

/* ---------------- review: same expression, new sentences (all lessons) ---------------- */
const DAY = 864e5, GAPS = [0, 1, 3, 7, 14, 30, 60];
const hasKey = () => provider() === 'gemini' && !!settings.get('geminiKey', '');
function reviewItems(L) {
  if (!L) return [];
  return L.sents.filter(s => !s.nm && (L.stars?.[s.id] || L.notes?.some(n => n.sid === s.id && n.state === 'done')));
}
const isDue = (L, s) => { const r = L.review?.[s.id]; return !r || (r.due || 0) <= Date.now(); };
const allLessons = () => S.list.map(l => (S.L && l.id === S.L.id ? S.L : l));
function reviewBadge() {
  const b = $('#bReview'); let all = 0, due = 0;
  for (const L of allLessons()) { const it = reviewItems(L); all += it.length; due += it.filter(s => isDue(L, s)).length; }
  b.hidden = !all; b.textContent = due ? `복습 ${due}` : '복습';
  b.classList.toggle('pri', due > 0);
}
const RV = { cards: [], i: 0, shown: false, fails: {} };
const rvAud = new Audio(); let rvEnd = null, rvLid = null;
rvAud.addEventListener('timeupdate', () => { if (rvEnd != null && rvAud.currentTime >= rvEnd) { rvAud.pause(); rvEnd = null; } });
$('#bReview').onclick = startReview;
async function startReview() {
  if (S.L) { setPos(); await lessons.put(S.L); }
  await refreshList(S.L?.id);
  // due sentences from every lesson, current lesson first; if nothing is due, the soonest ones
  let pool = [];
  for (const L of allLessons().sort((x, y) => (y === S.L) - (x === S.L))) for (const s of reviewItems(L)) pool.push({ L, s, due: L.review?.[s.id]?.due || 0 });
  if (!pool.length) return toast('★ 표시하거나 ❓ 설명을 본 문장이 복습 대상이에요.');
  let items = pool.filter(x => x.due <= Date.now());
  if (!items.length) items = pool.sort((a, b) => a.due - b.due);
  items = items.slice(0, 12);
  $('#rvBody').innerHTML = '<p class="hint"><span class="spin"></span> 새 예문을 만드는 중…</p>'; $('#rvProg').textContent = '';
  $('#dReview').showModal(); vid.pause();
  if (hasKey()) {
    for (const L of [...new Set(items.map(x => x.L))]) {
      L.review ||= {};
      const need = items.filter(x => x.L === L && !L.review[x.s.id]?.ex).map(x => x.s);
      if (!need.length) continue;
      try {
        const r = await askJSON(reviewPrompt({ title: L.title, items: need.map(s => { const ns = L.notes.filter(n => n.sid === s.id && n.state === 'done'); return { id: s.id, en: s.en, why: ns.map(n => n.why).filter(Boolean).join('; '), focus: ns.filter(n => n.kind === 'phrase').map(n => n.phrase).join(', ') }; }) }), { think: 'low', timeout: 180, onStatus: m => $('#rvBody').innerHTML = `<p class="hint"><span class="spin"></span> ${esc(m)}</p>` });
        for (const x of (Array.isArray(r) ? r : (r?.items || []))) {
          if (!x?.id || !x.en_ko?.en || !x.ko_en?.ko) continue;
          const ex = { expr: String(x.expr || ''), en_ko: { en: String(x.en_ko.en), ko: String(x.en_ko.ko || '') }, ko_en: { ko: String(x.ko_en.ko), en: String(x.ko_en.en || '') }, note: String(x.note || '') };
          L.review[x.id] = { ...(L.review[x.id] || { box: 0, due: 0 }), ex, at: Date.now() };
        }
        touch(L);
      } catch (e) { toast('새 예문을 만들지 못한 문장은 듣기·해석만 해요: ' + e.message, 4000); }
    }
  }
  const hasMedia = {};
  for (const L of new Set(items.map(x => x.L))) hasMedia[L.id] = (L === S.L && !!vid.src) || !!(await media.get(L.id).catch(() => null));
  RV.cards = []; RV.fails = {};
  for (const { L, s } of items) {
    const ex = L.review?.[s.id]?.ex;
    if (hasMedia[L.id]) RV.cards.push({ L, s, type: 'listen' });
    if (ex) RV.cards.push({ L, s, type: 'en_ko', ex }, { L, s, type: 'ko_en', ex });
    else if (!hasMedia[L.id]) RV.cards.push({ L, s, type: 'read' });
  }
  RV.i = 0; RV.shown = false; RV.played = false; RV.n = items.length; renderReview();
}
const hlExpr = (text, expr) => { const t = esc(text); if (!expr) return t; const e = esc(expr).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return t.replace(new RegExp(e, 'i'), m => `<b>${m}</b>`); };
function renderReview() {
  const c = RV.cards[RV.i], body = $('#rvBody');
  if (!c) { body.innerHTML = `<div class="rvdone"><b>끝!</b><p>${RV.n}문장 복습했어요. 맞힌 문장은 다음 복습이 점점 뒤로 밀려요.</p><div class="row"><button class="btn pri" value="close">닫기</button></div></div>`; $('#rvProg').textContent = ''; reviewBadge(); return; }
  $('#rvProg').textContent = `${RV.i + 1} / ${RV.cards.length} · ${c.L.title}`;
  const s = c.s, ko = s.ko ? esc(s.ko) : '';
  let q = '', a = '';
  if (c.type === 'listen') { q = `<p class="rvk">듣고 해석해 보세요</p><button class="btn" type="button" data-rv="play">▶ 다시 듣기</button>`; a = `<p class="rven en">${esc(s.en)}</p><p class="rvko">${ko}</p>`; }
  else if (c.type === 'read') { q = `<p class="rvk">해석해 보세요</p><p class="rven en">${esc(s.en)}</p>`; a = `<p class="rvko">${ko}</p>`; }
  else if (c.type === 'en_ko') { q = `<p class="rvk">새 예문 해석 · <span class="en">${esc(c.ex.expr)}</span></p><p class="rven en">${hlExpr(c.ex.en_ko.en, c.ex.expr)}</p>`; a = `<p class="rvko">${esc(c.ex.en_ko.ko)}</p>${c.ex.note ? `<p class="hint">💡 ${esc(c.ex.note)}</p>` : ''}`; }
  else { q = `<p class="rvk">영어로 바꿔 보세요 · <span class="en">${esc(c.ex.expr)}</span>를 써서</p><p class="rven">${esc(c.ex.ko_en.ko)}</p><textarea id="rvIn" rows="2" class="en" placeholder="말해 보거나 써 보세요 (선택)"></textarea>${hasKey() ? '<div class="row" style="justify-content:flex-start"><button class="lnk" type="button" data-rv="check">AI로 확인</button></div><div id="rvChk"></div>' : ''}`; a = `<p class="rven en">${hlExpr(c.ex.ko_en.en, c.ex.expr)}</p><p class="hint">원래 문장: <span class="en">${esc(s.en)}</span></p>`; }
  body.innerHTML = `<div class="rvq">${q}</div>${RV.shown ? `<div class="rva">${a}</div><div class="row"><button class="btn" type="button" data-rv="again">다시 볼래요</button><button class="btn pri" type="button" data-rv="good">알겠어요</button></div>` : `<div class="row"><button class="btn pri" type="button" data-rv="show">정답 보기</button></div>`}`;
  if (c.type === 'listen' && !RV.shown && !RV.played) { RV.played = true; playClip(c.L, s); }
}
async function playClip(L, s) {
  if (rvLid !== L.id) {
    if (rvAud.src && rvAud.dataset.own) URL.revokeObjectURL(rvAud.src);
    if (L === S.L && vid.src) { rvAud.src = vid.src; delete rvAud.dataset.own; }
    else { const blob = await media.get(L.id); if (!blob) return; rvAud.src = URL.createObjectURL(blob); rvAud.dataset.own = '1'; }
    rvLid = L.id;
    await new Promise(r => rvAud.readyState >= 1 ? r() : rvAud.addEventListener('loadedmetadata', r, { once: true }));
  }
  vid.pause(); rvEnd = s.t1 + 0.2; rvAud.currentTime = Math.max(0, s.t0 - 0.15); rvAud.play().catch(() => { });
}
$('#rvBody').addEventListener('click', async e => {
  const b = e.target.closest('[data-rv]'); if (!b) return;
  const c = RV.cards[RV.i], L = c.L, act = b.dataset.rv;
  if (act === 'play') return playClip(L, c.s);
  if (act === 'show') { RV.shown = true; const v = $('#rvIn')?.value; renderReview(); if (v && $('#rvIn')) $('#rvIn').value = v; return; }
  if (act === 'check') {
    const v = $('#rvIn').value.trim(); if (!v) return toast('먼저 영어 문장을 써 주세요.');
    $('#rvChk').innerHTML = '<p class="hint"><span class="spin"></span> 확인 중…</p>';
    try { const r = await askJSON(checkPrompt({ expr: c.ex.expr, ko: c.ex.ko_en.ko, model: c.ex.ko_en.en, answer: v }), { think: 'low' }); $('#rvChk').innerHTML = `<p class="rvchk ${r.ok ? 'ok' : ''}">${r.ok ? '👍' : '✍️'} ${esc(r.why || '')}${r.fix && r.fix !== v ? `<br><span class="en">${esc(r.fix)}</span>` : ''}</p>`; }
    catch (err) { $('#rvChk').innerHTML = `<p class="hint">${esc(err.message)}</p>`; }
    return;
  }
  const key = L.id + ':' + c.s.id;
  if (act === 'again') RV.fails[key] = true;
  const next = RV.cards[RV.i + 1];
  if (!next || next.s.id !== c.s.id || next.L !== L) {   // last card of this sentence: schedule it
    L.review ||= {};
    const r = L.review[c.s.id] ||= { box: 0, due: 0 };
    r.box = RV.fails[key] ? 0 : Math.min((r.box || 0) + 1, GAPS.length - 1);
    r.due = Date.now() + (RV.fails[key] ? 10 * 60e3 : GAPS[r.box] * DAY); r.at = Date.now();
    touch(L);
  }
  RV.i++; RV.shown = false; RV.played = false; renderReview();
});
$('#dReview').addEventListener('close', () => { rvAud.pause(); rvEnd = null; reviewBadge(); });

/* ---------------- earcon (earbud feedback) ---------------- */
const beepUrl = (() => {
  const sr = 22050, n = Math.floor(sr * 0.12), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, x) => [...x].forEach((ch, k) => v.setUint8(o + k, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let k = 0; k < n; k++) { const env = Math.min(1, k / 200, (n - k) / 400); v.setInt16(44 + k * 2, Math.sin(2 * Math.PI * 1320 * k / sr) * 0.35 * env * 32767, true); }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
})();
function earcon(times = 1) { if (times > 1) setTimeout(() => earcon(times - 1), 180); new Audio(beepUrl).play().catch(() => { }); }

/* ---------------- Google Drive sync ---------------- */
let pushT = null;
function schedulePush(posOnly) {
  const L = S.L;
  if (posOnly && L?.drive && (L.posAt || 0) > (L.drive.pushed || 0)) { L.upd = Date.now(); saveSoon(L, 300); }
  if (!drive.signedIn()) { cloudDot(); return; }
  clearTimeout(pushT); pushT = setTimeout(() => runSync({ quiet: true }), posOnly ? 1500 : 5000);
}
function cloudDot() {
  const pending = S.list.some(l => !l.drive?.json || (l.upd || 0) > (l.drive.pushed || 0)) || (S.L?.drive && (S.L.upd || 0) > (S.L.drive.pushed || 0));
  $('#bCloud').classList.toggle('dot', !!((!drive.signedIn() && drive.everSignedIn()) || pending));
  $('#bCloud').title = drive.signedIn() ? 'Drive 동기화' : 'Drive 동기화 (눌러서 로그인)';
}
async function runSync({ send = [], quiet = false } = {}) {
  clearTimeout(pushT);
  if (S.L) { setPos(); await lessons.put(S.L); }
  try {
    const r = await syncAll({
      send, onStatus: m => { if (!quiet || /올리는|받는/.test(m)) status(m); },
      onLesson: (id, M) => {
        if (S.L?.id !== id) return;
        if (!M) { for (const el of [videoEl, audioEl]) { el.pause(); el.removeAttribute('src'); } S.L = null; return; }   // deleted on another device
        const m = merge(S.L, M); m.drive = M.drive;   // keep edits made while syncing
        const moved = m.pos !== S.L.pos;
        Object.assign(S.L, m); renderLines(); renderCard();
        if (moved && vid.src && vid.paused) { seekTo(m.pos || 0); select(Math.max(0, sentenceAt(m.sents, m.pos || 0))); }   // continue where the other device stopped
      },
    });
    settings.set('lastSync', Date.now());
    setTimeout(explainStarred, 1000);
    await refreshList(S.L?.id);
    reviewBadge();
    if (!S.L && S.list.length) openLesson(S.list[0].id);
    else if (!S.L) { $('#study').hidden = true; $('#empty').hidden = false; }
    else if (S.L && !vid.src && S.L.drive?.media) openLesson(S.L.id);
    if (!quiet) toast(r.added || r.pulled || r.pushed || r.removed ? `동기화했어요 (받음 ${r.added + r.pulled}, 올림 ${r.pushed}${r.removed ? `, 삭제 ${r.removed}` : ''})` : '이미 최신이에요.');
    syncInfo();
  } catch (e) {
    status('');
    if (e.code === 'auth') { if (!quiet) toast('Google 로그인이 필요해요. 위의 구름 버튼을 눌러 주세요.'); }
    else toast('동기화 실패: ' + e.message, 4000);
  }
  cloudDot();
}
function syncInfo() {
  const L = S.L, last = settings.get('lastSync', 0);
  $('#syncWho').textContent = drive.signedIn() ? 'Google Drive에 연결됨' : drive.everSignedIn() ? '로그인이 만료됐어요. 아래 버튼을 누르면 다시 연결돼요.' : 'Google 계정으로 로그인하면 PC와 폰이 같은 레슨을 써요.';
  $('#syncLast').textContent = last ? `마지막 동기화 ${new Date(last).toLocaleString()}` : '';
  const onDrive = !!L?.drive?.json;
  $('#bSend').hidden = true;   // every lesson is uploaded on sync now
  $('#syncLesson').textContent = !L ? '' : onDrive ? `"${L.title}"은(는) Drive에 있어요. 표시·설명·재생 위치가 자동으로 맞춰져요.` : L.kind === 'audio' ? `"${L.title}"은(는) 다음 동기화 때 오디오와 함께 Drive에 올라가요.` : `"${L.title}"은(는) 영상이라 스크립트·해석·표시만 올라가요. 폰에서 들으려면 변환기가 만든 오디오로 가져오세요.`;
  if (L && !onDrive && L.kind !== 'audio') $('#bSend').hidden = true;
  $('#bSyncNow').textContent = drive.signedIn() ? '지금 동기화' : '로그인하고 동기화';
}
$('#bCloud2').onclick = () => $('#bCloud').click();
$('#bCloud').onclick = () => { syncInfo(); $('#dSync').showModal(); };
$('#bSyncNow').onclick = async () => {
  try { await drive.signIn(); } catch (e) { return toast(e.message); }
  $('#dSync').close(); runSync();
};
$('#bSend').onclick = async () => {
  const L = S.L; if (!L) return;
  if (!(await media.get(L.id))) return toast('이 브라우저에 오디오가 없어요. 오디오를 다시 열어 주세요.');
  try { await drive.signIn(); } catch (e) { return toast(e.message); }
  $('#dSync').close(); runSync({ send: [L.id] });
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && S.L) { setPos(); lessons.put(S.L); } });

/* ---------------- lesson manager (delete / duplicates) ---------------- */
const normTitle = t => String(t || '').toLowerCase().replace(/\s*\[[\w-]{11}\]$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
// how much study a lesson holds: keep the one with the most when removing duplicates
const progress = l => Object.keys(l.stars || {}).length * 5 + (l.notes || []).length * 3 + Object.keys(l.review || {}).length * 5 + (l.sents || []).filter(s => s.ko).length / 50 + (l.drive?.json ? 1 : 0);
function renderManager() {
  const groups = {}; for (const l of S.list) (groups[normTitle(l.title)] ||= []).push(l.id);
  $('#lsList').innerHTML = S.list.map(l => {
    const dup = groups[normTitle(l.title)].length > 1, n = (l.sents || []).filter(s => !s.nm).length, st = Object.keys(l.stars || {}).length;
    const d = new Date(l.created || 0);
    return `<li><label><input type="checkbox" value="${esc(l.id)}"><div><div class="t">${esc(l.title)}${l.id === S.L?.id ? '<span class="tag">지금 보는 중</span>' : ''}${dup ? '<span class="tag dup">중복</span>' : ''}</div>
      <div class="m">${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} · ${n}문장${st ? ` · ★${st}` : ''}${l.drive?.json ? ' · Drive' : l.kind === 'video' ? ' · 영상' : ' · 이 기기만'}</div></div></label></li>`;
  }).join('');
  lsState();
}
function lsPicked() { return [...$('#lsList').querySelectorAll('input:checked')].map(i => i.value); }
function lsState(confirming = false) {
  const ids = lsPicked(), b = $('#bLsDel');
  b.disabled = !ids.length; b.textContent = ids.length ? `${ids.length}개 삭제` : '삭제';
  $('#lsRow').hidden = confirming; $('#lsConfirm').hidden = !confirming; $('#lsAsk').hidden = !confirming;
  if (confirming) {
    const onDrive = S.list.filter(l => ids.includes(l.id) && l.drive?.json).length;
    $('#lsAsk').innerHTML = `레슨 ${ids.length}개와 그 안의 ★·설명·복습 기록을 지워요.${onDrive ? ` Drive에 있는 ${onDrive}개는 Drive 휴지통으로 옮겨서 폰에서도 다음 동기화 때 사라져요(30일 안에는 Drive 휴지통에서 되살릴 수 있어요).` : ' 되돌릴 수 없어요.'}`;
  }
}
function openManager() { renderManager(); $('#dLessons').showModal(); }
$('#lsList').addEventListener('change', () => lsState());
$('#bLsDup').onclick = () => {
  const groups = {}; for (const l of S.list) (groups[normTitle(l.title)] ||= []).push(l);
  const pick = new Set();
  for (const g of Object.values(groups)) if (g.length > 1) {
    const keep = g.slice().sort((a, b) => progress(b) - progress(a) || (b.created || 0) - (a.created || 0))[0];
    for (const l of g) if (l !== keep) pick.add(l.id);
  }
  for (const i of $('#lsList').querySelectorAll('input')) i.checked = pick.has(i.value);
  lsState();
  if (!pick.size) toast('중복된 레슨이 없어요.');
};
$('#bLsDel').onclick = () => lsState(true);
$('#bLsNo').onclick = () => lsState(false);
$('#bLsYes').onclick = async () => {
  const ids = lsPicked(); if (!ids.length) return;
  const targets = S.list.filter(l => ids.includes(l.id));
  const needDrive = targets.some(l => l.drive?.json || l.drive?.media);
  if (needDrive && !drive.signedIn()) { try { await drive.signIn(); } catch (e) { return toast('Drive 로그인이 필요해요: ' + e.message, 4000); } }
  $('#bLsYes').disabled = true;
  let failed = 0;
  for (const l of targets) {
    try {
      for (const f of [l.drive?.json, l.drive?.media]) if (f) await drive.trash(f).catch(e => { if (!/404|not ?found/i.test(e.message)) throw e; });
      await lessons.del(l.id); await media.del(l.id);
      if (S.L?.id === l.id) { for (const el of [videoEl, audioEl]) { el.pause(); el.removeAttribute('src'); } S.L = null; }
    } catch (e) { failed++; console.warn('delete failed', l.id, e); }
  }
  $('#bLsYes').disabled = false;
  await refreshList(S.L?.id);
  if (!S.L) { if (S.list.length) await openLesson(S.list[0].id); else { $('#study').hidden = true; $('#empty').hidden = false; $('#artTitle').textContent = ''; } }
  reviewBadge();
  if (S.list.length) renderManager(); else $('#dLessons').close();
  toast(failed ? `${targets.length - failed}개 지웠고 ${failed}개는 실패했어요. 잠시 뒤 다시 해 주세요.` : `레슨 ${targets.length}개를 지웠어요.`, 3200);
};

/* ---------------- start ---------------- */
(async () => {
  await refreshList();
  const last = settings.get('lastLesson', '');
  if (last && S.list.some(l => l.id === last)) { $('#lessonSel').value = last; await openLesson(last); }
  if (drive.signedIn()) runSync({ quiet: true }); else cloudDot();
  if (settings.get('ytJob', null)) pollJob();
  if (!settings.get('geminiKey', '') && provider() === 'gemini') setTimeout(() => keyHint(), 800);
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
