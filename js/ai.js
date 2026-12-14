// AI: Gemini API free tier (default) with automatic model fallback, or Claude by copy-paste.
import { settings } from './store.js';

export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

export const provider = () => settings.get('provider', 'gemini');   // 'gemini' | 'claude'
export const geminiKey = () => settings.get('geminiKey', '');

class AIError extends Error { constructor(msg, code) { super(msg); this.code = code; } }
const noThink = new Set();
const noMinimal = new Set();   // models that reject thinkingLevel 'minimal'
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseJSON(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { } }
  throw new AIError('응답을 JSON으로 읽지 못했어요.', 'bad_json');
}

/** Ask Gemini for JSON. Walks down the model list on quota (429) or unknown model (404). */
async function gemini(prompt, { onStatus, think, onPartial, timeout = 60 } = {}) {
  const key = geminiKey();
  if (!key) throw new AIError('설정에서 Gemini API 키를 넣어 주세요.', 'no_key');
  let start = Math.max(0, GEMINI_MODELS.indexOf(settings.get('geminiModel', GEMINI_MODELS[0])));
  // skip models whose daily free quota already ran out today
  const today = new Date().toISOString().slice(0, 10);
  const spent = settings.get('spent', {});
  if (spent.day !== today) { spent.day = today; spent.models = []; settings.set('spent', spent); }
  while (start < GEMINI_MODELS.length - 1 && spent.models.includes(GEMINI_MODELS[start])) start++;
  let lastErr = null;
  for (let mi = start; mi < GEMINI_MODELS.length; mi++) {
    const model = GEMINI_MODELS[mi];
    const lv = think === 'minimal' && noMinimal.has(model) ? 'low' : think;
    let tc = lv && !noThink.has(model) ? { thinkingLevel: lv } : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let r, timedOut = false;
      // no answer for too long: give up on this model (a stuck request otherwise spins forever)
      const ac = new AbortController(); let timer;
      const arm = sec => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, sec * 1000); };
      arm(timeout);
      const generationConfig = { responseMimeType: 'application/json', temperature: 0.3, ...(tc ? { thinkingConfig: tc } : {}) };
      try {
        r = await fetch(`${BASE}${model}:${onPartial ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig }),
          signal: ac.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        if (timedOut) { lastErr = new AIError(`${model}가 ${timeout}초 넘게 답이 없어요.`, 'timeout'); break; }
        lastErr = new AIError('인터넷 연결이 불안정해서 Gemini에 연결하지 못했어요.', 'network'); await sleep(1500); continue;
      }
      if (r.ok) {
        let text = '';
        try {
        if (onPartial && r.body) {
          // server-sent events: each "data:" line is a JSON chunk with the next piece of text
          const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
          for (;;) {
            const { done, value } = await rd.read(); if (done) break;
            buf += dec.decode(value, { stream: true });
            let k; while ((k = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
              if (!line.startsWith('data:')) continue;
              try { const c = JSON.parse(line.slice(5)); text += c?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''; arm(40); onPartial(text); } catch { }
            }
          }
        } else {
          const j = await r.json();
          text = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
        }
        } catch (e) {
          clearTimeout(timer);
          if (timedOut) { lastErr = new AIError(`${model}가 ${timeout}초 넘게 답이 없어요.`, 'timeout'); break; }
          lastErr = new AIError('응답을 받다가 연결이 끊겼어요.', 'network'); await sleep(1500); continue;
        }
        clearTimeout(timer);
        if (!text) { lastErr = new AIError('Gemini가 빈 응답을 보냈어요.', 'empty'); break; }
        settings.set('lastModel', model);
        return parseJSON(text);
      }
      clearTimeout(timer);
      const body = await r.text().catch(() => '');
      // model doesn't accept a thinking level: remember and retry without it
      if (r.status === 400 && tc && /think/i.test(body)) {
        if (tc.thinkingLevel === 'minimal') { noMinimal.add(model); tc = { thinkingLevel: 'low' }; }
        else { noThink.add(model); tc = null; }
        attempt--; continue;
      }
      if (r.status === 400 && /API key|API_KEY/i.test(body)) throw new AIError('Gemini API 키가 올바르지 않아요. 설정에서 확인해 주세요.', 'bad_key');
      if (r.status === 403) throw new AIError('이 키로는 Gemini를 쓸 수 없어요(403). 키의 사용 제한을 확인해 주세요.', 'forbidden');
      if (r.status === 404) { lastErr = new AIError(`${model} 모델을 찾지 못했어요.`, 'no_model'); break; }
      if (r.status === 429) {
        const perDay = /PerDay|per day|daily/i.test(body);
        lastErr = new AIError(`${model} 무료 한도에 걸렸어요.`, 'quota');
        if (perDay) { spent.models.push(model); settings.set('spent', spent); break; }   // daily quota: next model
        const wait = Number((body.match(/retry in ([\d.]+)s/i) || [])[1]) || (attempt + 1) * 12;
        onStatus?.(`${model} 분당 한도, ${Math.ceil(wait)}초 뒤 다시 시도`);
        if (wait > 70) break;
        await sleep(wait * 1000);
        continue;
      }
      if (r.status >= 500) { lastErr = new AIError(`Gemini 서버 오류(${r.status})`, 'server'); onStatus?.(`Gemini 서버가 바빠요(${r.status}), 다시 시도 ${attempt + 1}/3`); await sleep(3000); continue; }
      throw new AIError(`Gemini 오류 ${r.status}: ${body.slice(0, 200)}`, 'http');
    }
    if (mi + 1 < GEMINI_MODELS.length) onStatus?.(`${lastErr?.code === 'timeout' ? '답이 늦어서 ' : ''}${GEMINI_MODELS[mi + 1]}(으)로 바꿔서 시도`);
  }
  throw lastErr || new AIError('Gemini 요청에 실패했어요.', 'unknown');
}

/**
 * Main entry. With provider 'claude' (or when Gemini quota runs out and the user agrees),
 * `manual(prompt)` must return the pasted JSON text from a Claude chat.
 */
export async function askJSON(prompt, { manual, onStatus, think, onPartial, timeout } = {}) {
  if (provider() === 'claude') return parseJSON(await manual(prompt));
  try { return await gemini(prompt, { onStatus, think, onPartial, timeout }); }
  catch (e) {
    if ((e.code === 'quota' || e.code === 'no_model') && manual) return parseJSON(await manual(prompt, e.message));
    throw e;
  }
}

/* ---------------- prompts ---------------- */
export function translatePrompt({ title, before, lines }) {
  return `These lines come from an automatic English transcript (Whisper) of "${title}", a recording a Korean professional uses to study English listening (often business video calls; some may be lectures or YouTube talks). Some participants may have spoken Korean; Whisper turns Korean speech into fluent-looking English that does not fit the conversation.
For each line give a natural Korean translation for a Korean professional, and set "junk": true only for lines that are clearly misheard Korean or nonsense unrelated to the surrounding discussion.
Context before: ${before || '(start)'}
Lines:
${lines.map(x => `${x.id}: ${x.spk ? `[${x.spk}] ` : ''}${x.en}`).join('\n')}
Return JSON only: {"items":[{"id":"<id>","ko":"한국어 해석","junk":false}]}`;
}

export function namesPrompt({ title, lines }) {
  return `A transcript of "${title}" has speaker labels from automatic diarization. Guess each speaker's real name or role from what is said (self-introductions, people addressing each other, company names). If unknown, give a short role like "진행자" or "CR 엔지니어". Keep it under 20 characters.
Lines:
${lines.join('\n')}
Return JSON only: {"names":{"Speaker 1":"name or role", "...":"..."}}`;
}

const SENT_JSON = `Return JSON only (all explanation text in Korean, compact: each field 1-2 short sentences):
{"diag":"왜 이 문장이 어렵게/말이 꼬이게 느껴지는지 핵심 진단 1~2문장",
"causes":[{"t":"원인 이름 + 해당 영어 구절 (예: 중간 끼어들기 (as she mentioned, I think))","d":"한 문장 설명"}],
"skeleton":"the full sentence in English with inserted asides/fillers wrapped in (parentheses) and dropped words restored in [brackets]",
"gist":[["앞부분","뼈대 기준 한국어 요지"]],
"chunks":[["English meaning chunk, exact words, in order, covering the whole sentence","한국어 직독직해"]],
"nuance":"화자 입장·맥락에서 숨은 뉘앙스 1~2문장 (특별한 게 없으면 빈 문자열)",
"tip":"들을 때 잡아야 할 핵심 덩어리 한 문장",
"reason":"학습자 메모 말투 한 줄 (예: 주어 생략+삽입구로 문장이 꼬여 들림)"}
causes: 1-3 items. gist: 1-3 items. If the sentence is simple, keep causes to the one real difficulty.`;
const PHR_JSON = `Return JSON only (all explanation text in Korean, compact):
{"meaning":"뜻 한 문장 (Start right after the phrase; the app prints the phrase before it, e.g. 는 \\"그런 방향으로\\"라는 뜻의 자주 쓰는 비즈니스 표현입니다.)",
"image":["단어 이미지·어원으로 이해하는 짧은 bullet 2~3개"],
"here":"이 문장과 앞뒤 흐름에서 정확히 무슨 뜻인지 2~3문장",
"patterns":[{"e":"related variant","k":"한국어 뜻","x":"short natural English example","xk":"한국어 번역"}],
"uses":[{"s":"자주 쓰는 상황 (짧게)","x":"English example","xk":"한국어 번역"}],
"tip":"바로 써먹는 활용 팁 한 문장",
"reason":"학습자 메모 말투 한 줄"}
patterns 2-3 items, uses 0-3 items.`;

export function explainPrompt({ title, profile, before, after, sentence, spk, ko, focus, feedback }) {
  const head = `A Korean professional studies English listening with the recording "${title}". Transcript lines come from automatic subtitles, so they may contain small recognition errors; if a word looks misheard, say so briefly.

Their past notes about what they find hard (phrase — why):
${profile || '(none yet)'}

Context before:
${before || '(none)'}

Sentence${spk ? ` (${spk})` : ''}: ${sentence}
${ko ? `Korean translation: ${ko}\n` : ''}
Context after:
${after || '(none)'}
`;
  const fb = feedback ? `\nThey read your earlier explanation and asked: "${feedback}". Answer that question directly within the same JSON format.\n` : '';
  if (focus) return head + `\nThey dragged and marked this part as not understood: "${focus}". Explain this phrase as used here.${fb}\n${PHR_JSON}`;
  return head + `\nThey tapped "I didn't understand this sentence" for the whole sentence. First guess from their past notes why it is hard for them, then break it down.${fb}\n${SENT_JSON}`;
}

const arr = v => Array.isArray(v) ? v : [];
export function cleanX(g, kind) {
  if (!g || typeof g !== 'object') return null;
  if (kind === 'phrase') return { meaning: String(g.meaning || ''), image: arr(g.image).map(String).slice(0, 3), here: String(g.here || ''), patterns: arr(g.patterns).filter(v => v && v.e).map(v => ({ e: String(v.e), k: String(v.k || ''), x: String(v.x || ''), xk: String(v.xk || '') })).slice(0, 3), uses: arr(g.uses).filter(v => v && v.x).map(v => ({ s: String(v.s || ''), x: String(v.x), xk: String(v.xk || '') })).slice(0, 3), tip: String(g.tip || '') };
  return { diag: String(g.diag || ''), causes: arr(g.causes).filter(v => v && v.t).map(v => ({ t: String(v.t), d: String(v.d || '') })).slice(0, 3), skeleton: String(g.skeleton || ''), gist: arr(g.gist).filter(Array.isArray).map(v => [String(v[0]), String(v[1] || '')]).slice(0, 3), chunks: arr(g.chunks).filter(Array.isArray).map(v => [String(v[0]), String(v[1] || '')]), nuance: String(g.nuance || ''), tip: String(g.tip || '') };
}

/* ---------------- review ---------------- */
export function reviewPrompt({ title, items }) {
  return `A Korean professional studies English listening with "${title}". For each sentence they marked as hard, make review drills that reuse the SAME key expression or structure in NEW situations (business meetings, emails, daily work), not word lists.
Items (id | sentence | what was hard, if known):
${items.map(x => `${x.id} | ${x.en}${x.why ? ` | ${x.why}` : ''}${x.focus ? ` | focus phrase: ${x.focus}` : ''}`).join('\n')}
For each item:
- "expr": the key expression/structure to practice (short, from the sentence)
- "en_ko": a new natural English sentence using expr (different topic), with its Korean meaning "ko"
- "ko_en": a Korean sentence to translate into English using expr, with a natural model answer "en"
- "note": one short Korean tip on using expr
Return JSON only: {"items":[{"id":"<id>","expr":"...","en_ko":{"en":"...","ko":"..."},"ko_en":{"ko":"...","en":"..."},"note":"..."}]}`;
}
export function checkPrompt({ expr, ko, model, answer }) {
  return `A Korean learner translated a Korean sentence into English, practicing the expression "${expr}".
Korean: ${ko}
Model answer: ${model}
Learner: ${answer}
Judge naturalness and meaning, be encouraging but precise. Return JSON only (Korean text): {"ok":true|false,"fix":"corrected natural English (same as learner if fine)","why":"한두 문장 피드백"}`;
}
