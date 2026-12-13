// Listening Lab: study screen (PC first; phone listening mode comes in M3).
import { parseCues, buildSentences, sentenceAt, fmtT } from './srt.js';
import { lessons, media, saveSoon, settings } from './store.js';
import { askJSON, translatePrompt, namesPrompt, explainPrompt, cleanX, GEMINI_MODELS, provider } from './ai.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const vid = $('#vid');
const MEDIA_KEEP_MAX = 400 * 1024 * 1024;   // keep media in this browser up to 400MB

const S = { list: [], L: null, cur: -1, pick: '', repeat: false, a: null, b: null, tr: null, jumpedAt: 0 };

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms); }
let keyHinted = false;
function keyHint(force) { status('Gemini 키 필요'); if (force || !keyHinted) toast('설정(⚙︎)에서 Gemini API 키를 넣으면 해석과 설명이 만들어져요.', 3500); keyHinted = true; }
function status(msg) { $('#aiStatus').textContent = msg || ''; }
const sents = () => S.L?.sents || [];
const visible = s => !s.nm || $('#showNm').checked;
const spkName = spk => (spk && S.L?.names?.[spk]) || spk || '';

/* ---------------- lessons ---------------- */
async function refreshList(selectId) {
  S.list = (await lessons.all()).sort((x, y) => y.created - x.created);
  const sel = $('#lessonSel');
  sel.innerHTML = S.list.length ? S.list.map(l => `<option value="${esc(l.id)}">${esc(l.title)}</option>`).join('') : '<option value="">레슨 없음</option>';
  if (selectId) sel.value = selectId;
}
async function openLesson(id) {
  if (S.L && vid.src) { S.L.pos = +vid.currentTime.toFixed(1); await lessons.put(S.L); }
  const L = await lessons.get(id);
  if (!L) return;
  L.stars ||= {}; L.notes ||= []; L.names ||= {};
  S.L = L; S.cur = -1; S.repeat = false; S.a = S.b = null; S.pick = '';
  settings.set('lastLesson', id);
  $('#empty').hidden = true; $('#study').hidden = false;
  $('#artTitle').textContent = L.title;
  $('#mediaBox').classList.toggle('audio', L.kind === 'audio');
  const blob = await media.get(id);
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.removeAttribute('src');
  $('#bRelink').hidden = !!blob;
  if (blob) { vid.src = URL.createObjectURL(blob); vid.addEventListener('loadedmetadata', () => { if (L.pos) vid.currentTime = L.pos; }, { once: true }); }
  vid.playbackRate = Number($('#rateSel').value);
  renderLines(); $('#lines').scrollTop = 0; select(Math.max(0, sentenceAt(L.sents, L.pos || 0)), { scroll: true });
  updateCtrl();
  if (L.sents.some(s => !s.ko && !s.nm)) translateAll();
}

async function importFiles(mediaFile, srtFile, title) {
  if (!srtFile) return toast('자막(srt) 파일을 골라 주세요.');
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
  if (spk.size > 1) guessNames(true);
}

/* ---------------- script list ---------------- */
function renderLines() {
  const L = S.L; if (!L) return;
  let prevSpk = null;
  $('#lines').innerHTML = L.sents.map((s, i) => {
    if (!visible(s)) return '';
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
  const i = +li.dataset.i; select(i); seekTo(sents()[i].t0); S.a = S.b = null; updateCtrl();
});
$('#showNm').addEventListener('change', renderLines);

function select(i, { scroll = true } = {}) {
  const ss = sents(); if (i < 0 || i >= ss.length) return;
  if (i !== S.cur) S.pick = '';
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
  c.innerHTML = `<div class="who">${s.spk ? `<span>${esc(spkName(s.spk))}</span>` : ''}<span>${fmtT(s.t0)}</span>${starred ? '<span class="star">★ 표시함</span>' : ''}${s.nm ? '<span>숨긴 줄</span>' : ''}</div>
    <p class="s-en en" id="sEn">${esc(s.en)}</p>
    <p class="s-ko">${s.ko ? esc(s.ko) : (S.tr ? '<span class="spin"></span> 해석 만드는 중' : '')}</p>
    <div class="acts">
      <button class="btn pri" id="bAsk" title="이해 안 됨 (M). 문장에서 드래그한 뒤 누르면 그 구절만 설명해요">${S.pick ? '❓ 구절 설명' : '❓ 이해 안 됨'}</button>
      <button class="btn${starred ? ' on' : ''}" id="bStar" title="문장 표시 (S)">★ 표시</button>
    </div>
    ${notes.slice().reverse().map(n => noteHTML(n)).join('')}`;
}
function noteHTML(n) {
  if (n.state === 'guessing') return `<div class="xp"><span class="spin"></span> ${n.kind === 'phrase' ? `<b class="en">${esc(n.phrase)}</b> 설명을 만드는 중…` : '문장을 풀어 보는 중…'}</div>`;
  if (n.state === 'error') return `<div class="xp"><span class="tag">${n.kind === 'phrase' ? '구절' : '문장 전체'}</span>설명을 만들지 못했어요. <button class="lnk" data-retry="${n.id}">다시 시도</button> <button class="lnk" data-del="${n.id}">지우기</button></div>`;
  return `<div class="xp"><div><span class="tag">${n.kind === 'phrase' ? '구절' : '문장 전체'}</span>${n.why ? `<span class="gw">${esc(n.why)}</span>` : ''}</div>${xpHTML(n)}
    ${n.fb ? `<textarea id="fb_${n.id}" rows="2" placeholder="빗나간 점이나 더 궁금한 점 (예: 해석은 알겠는데 소리가 안 들렸어)"></textarea><div class="row"><button class="btn" data-fbx="${n.id}">취소</button><button class="btn pri" data-refine="${n.id}">이걸로 다시 설명</button></div>`
      : `<div class="row" style="justify-content:flex-start"><button class="lnk" data-fb="${n.id}">빗나갔어요 / 다시 물어보기</button><button class="lnk" data-del="${n.id}">지우기</button></div>`}</div>`;
}
$('#card').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  const L = S.L, d = t.dataset;
  if (t.id === 'bAsk') return markHard();
  if (t.id === 'bStar') return toggleStar();
  const n = L.notes.find(x => x.id === (d.retry || d.del || d.fb || d.fbx || d.refine));
  if (!n) return;
  if (d.del) { L.notes = L.notes.filter(x => x !== n); saveSoon(L); renderCard(); }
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
function markHard() {
  const s = sents()[S.cur]; if (!s) return;
  const focus = S.pick && s.en.includes(S.pick) ? S.pick : '';
  S.pick = ''; try { getSelection().removeAllRanges(); } catch { }
  const kind = focus ? 'phrase' : 'sentence';
  const dup = S.L.notes.find(x => x.sid === s.id && x.kind === kind && (kind === 'sentence' || x.phrase.toLowerCase() === focus.toLowerCase()) && x.state === 'done');
  if (dup) return toast('이미 설명이 있어요. 아래에서 확인하세요.');
  const n = { id: uid(), sid: s.id, kind, phrase: focus || s.en, created: Date.now(), state: 'guessing' };
  S.L.notes.push(n);
  runExplain(n);
}
async function runExplain(n, feedback) {
  const L = S.L; const i = L.sents.findIndex(x => x.id === n.sid); const s = L.sents[i];
  n.state = 'guessing'; renderCard();
  const c = ctxLines(i, 5, 3);
  const prompt = explainPrompt({ title: L.title, profile: profile(), before: c.before, after: c.after, sentence: s.en, spk: spkName(s.spk), ko: s.ko, focus: n.kind === 'phrase' ? n.phrase : '', feedback: feedback ? `${feedback}${n.why ? ` (earlier guess: ${n.why})` : ''}` : '' });
  try {
    const g = await askJSON(prompt, { manual: manualAsk, onStatus: status });
    const x = cleanX(g, n.kind);
    if (!x) throw new Error('empty');
    n.x = x; n.why = String(g.reason || n.why || ''); n.state = 'done';
    if (!L.stars[s.id]) { L.stars[s.id] = Date.now(); if (L === S.L) renderLines(); }
    if (n.why) { const p = settings.get('profile', []); p.push({ phrase: n.phrase.slice(0, 80), why: n.why, fb: !!feedback }); settings.set('profile', p.slice(-60)); }
  } catch (e) { n.state = 'error'; if (e.code === 'no_key') keyHint(true); else if (e.message !== 'cancel') toast(e.message || '설명을 만들지 못했어요.'); }
  status('');
  saveSoon(L);
  if (L === S.L) renderCard();
}
function toggleStar(fromEarbud) {
  const ss = sents(); let i = S.cur;
  if (fromEarbud && i > 0 && vid.currentTime - ss[i].t0 < 1.0 && Date.now() - S.jumpedAt > 3000) { i--; while (i > 0 && !visible(ss[i])) i--; }
  const s = ss[i]; if (!s) return;
  if (S.L.stars[s.id]) delete S.L.stars[s.id]; else S.L.stars[s.id] = Date.now();
  saveSoon(S.L); renderLines(); renderCard();
}

/* ---------------- translation ---------------- */
function trInfo() {
  const left = sents().filter(s => !s.ko && !s.nm).length;
  const el = $('#trInfo');
  if (S.tr) el.innerHTML = `<span class="spin"></span> 해석 ${S.tr.done}/${S.tr.total}`;
  else el.innerHTML = left ? `<button class="lnk" id="bTr">해석 없는 문장 ${left}개 번역</button>` : '';
  const b = $('#bTr'); if (b) b.onclick = () => translateAll();
}
async function translateAll() {
  const L = S.L; if (!L || S.tr) return;
  const todo = L.sents.filter(s => !s.ko && !s.nm);
  if (!todo.length) return;
  const BATCH = provider() === 'claude' ? 400 : 120;
  S.tr = { done: 0, total: todo.length }; trInfo(); renderCard();
  try {
    for (let k = 0; k < todo.length; k += BATCH) {
      if (S.L !== L) break;
      const batch = todo.slice(k, k + BATCH);
      const at = L.sents.indexOf(batch[0]);
      const before = L.sents.slice(Math.max(0, at - 3), at).map(x => x.en).join(' ');
      const r = await askJSON(translatePrompt({ title: L.title, before, lines: batch.map(x => ({ id: x.id, en: x.en, spk: spkName(x.spk) })) }), { manual: manualAsk, onStatus: status, think: 'low' });
      // Gemini sometimes returns a bare array instead of {items:[...]}
      const items = Array.isArray(r) ? r : (r?.items || r?.lines || []);
      let got = 0;
      for (const it of items) {
        const s = L.sents.find(x => x.id === String(it?.id ?? '')); if (!s) continue;
        if (it.junk) { s.nm = true; got++; } else if (it.ko) { s.ko = String(it.ko); got++; }
      }
      if (!got) throw new Error('해석 응답을 읽지 못했어요. 잠시 뒤 다시 눌러 주세요.');
      S.tr.done = Math.min(todo.length, k + BATCH);
      saveSoon(L); renderLines(); renderCard();
    }
  } catch (e) { if (e.code === 'no_key') keyHint(); else if (e.message !== 'cancel') toast(e.message || '해석을 만들지 못했어요.', 4000); }
  S.tr = null; status(''); trInfo(); if (S.L === L) { renderLines(); renderCard(); }
}

/* ---------------- speaker names ---------------- */
async function guessNames(auto) {
  const L = S.L; if (!L) return;
  const spks = [...new Set(L.sents.map(s => s.spk).filter(Boolean))];
  if (spks.length < 2 || (auto && Object.keys(L.names).length)) return;
  if (auto && provider() === 'claude') return;   // don't pop a copy-paste dialog unasked
  const lines = L.sents.filter(s => s.spk && !s.nm).slice(0, 160).map(s => `${s.spk}: ${s.en}`);
  try {
    const r = await askJSON(namesPrompt({ title: L.title, lines }), { manual: auto ? undefined : manualAsk, onStatus: status, think: 'low' });
    for (const [k, v] of Object.entries(r?.names || r || {})) if (spks.includes(k) && v) L.names[k] = String(v).slice(0, 24);
    saveSoon(L); renderLines(); renderCard();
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
  saveSoon(S.L); renderLines(); renderCard();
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
function seekTo(t) { S.jumpedAt = Date.now(); if (!vid.src) return; vid.currentTime = Math.max(0, Math.min(t, (vid.duration || t) - 0.05)); }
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
  select(i); seekTo(ss[i].t0 - 0.1);
  if (S.a != null && !S.repeat) { S.a = S.b = null; updateCtrl(); }
}
function toggleRepeat() {
  const ss = sents(); if (!ss.length) return;
  S.repeat = !S.repeat; S.a = S.b = null;
  // pressed right after a new sentence began on its own (not after a jump): repeat the one just heard
  if (S.repeat && S.cur > 0 && vid.currentTime - ss[S.cur].t0 < 1.0 && Date.now() - S.jumpedAt > 3000) {
    let j = S.cur - 1; while (j > 0 && !visible(ss[j])) j--;
    if (visible(ss[j])) { select(j); seekTo(ss[j].t0 - 0.1); }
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
  if (S.repeat && S.cur >= 0) { const s = ss[S.cur]; if (t >= s.t1 + 0.15 || t < s.t0 - 0.6) { vid.currentTime = Math.max(0, s.t0 - 0.1); return; } }
  else if (S.a != null && S.b != null && t >= S.b) { vid.currentTime = S.a; return; }
  if (!S.repeat) { const i = sentenceAt(ss, t); if (i !== S.cur) { let j = i; if (!visible(ss[j])) { /* keep showing last visible */ } select(j); } }
  if (document.visibilityState === 'visible') {
    $('#tCur').textContent = fmtT(t); $('#tDur').textContent = fmtT(vid.duration);
    if (!seeking) $('#seek').value = vid.duration ? Math.round(t / vid.duration * 1000) : 0;
  }
  if (Math.abs((L.pos || 0) - t) > 5) { L.pos = +t.toFixed(1); saveSoon(L, 2000); }
}
setInterval(tick, 80);
vid.addEventListener('timeupdate', tick);
vid.addEventListener('play', () => { $('#bPlay').textContent = '❚❚'; $('#bPlay').title = '일시정지 (Space)'; $('#bPlay').setAttribute('aria-label', '일시정지'); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
vid.addEventListener('pause', () => { $('#bPlay').textContent = '▶'; $('#bPlay').title = '재생 (Space)'; $('#bPlay').setAttribute('aria-label', '재생'); if (S.L) { S.L.pos = +vid.currentTime.toFixed(1); saveSoon(S.L, 300); } if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; });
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
  h('nexttrack', () => { toggleRepeat(); mediaMeta(); });
  h('previoustrack', () => { toggleStar(true); mediaMeta(); });
  h('seekbackward', () => back()); h('seekforward', () => fwd());
  h('seekto', d => seekTo(d.seekTime));
}

/* ---------------- import UI ---------------- */
function openImport() { $('#fMedia').value = ''; $('#fSrt').value = ''; $('#fTitle').value = ''; $('#dImport').showModal(); }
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
$('#lessonSel').addEventListener('change', () => { const id = $('#lessonSel').value; if (id) { vid.pause(); openLesson(id); } });

/* ---------------- settings ---------------- */
$('#sModel').innerHTML = GEMINI_MODELS.map(m => `<option>${m}</option>`).join('');
$('#bSettings').onclick = () => {
  document.querySelectorAll('input[name=prov]').forEach(r => r.checked = r.value === provider());
  $('#sKey').value = settings.get('geminiKey', '');
  $('#sModel').value = settings.get('geminiModel', GEMINI_MODELS[0]);
  const lm = settings.get('lastModel', ''); $('#sLast').textContent = lm ? `마지막으로 쓴 모델: ${lm}` : '';
  $('#dSettings').showModal();
};
function saveSettingsForm() {
  const p = document.querySelector('input[name=prov]:checked'); if (p) settings.set('provider', p.value);
  settings.set('geminiKey', $('#sKey').value.trim());
  settings.set('geminiModel', $('#sModel').value);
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

/* ---------------- start ---------------- */
(async () => {
  await refreshList();
  const last = settings.get('lastLesson', '');
  if (last && S.list.some(l => l.id === last)) { $('#lessonSel').value = last; openLesson(last); }
  if (!settings.get('geminiKey', '') && provider() === 'gemini') setTimeout(() => keyHint(), 800);
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
