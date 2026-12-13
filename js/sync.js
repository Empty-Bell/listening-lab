// Lesson sync through Google Drive. Merge is field-wise so PC and phone can both edit:
// stars/unstars and note tombstones carry timestamps, translations only ever fill in.
import { lessons, media } from './store.js';
import * as drive from './drive.js';

const LOCAL_ONLY = ['drive'];
export function forDrive(L) { const o = { ...L }; for (const k of LOCAL_ONLY) delete o[k]; o.notes = (o.notes || []).filter(n => n.state === 'done'); return o; }

const maxTs = (a = {}, b = {}) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) if (!(o[k] >= v)) o[k] = v; return o; };

export function merge(a, b) {
  if (!a) return { ...b };
  if (!b) return { ...a };
  const [older, newer] = (a.upd || 0) >= (b.upd || 0) ? [b, a] : [a, b];
  const m = { ...older, ...newer };
  const bs = new Map(b.sents.map(s => [s.id, s]));
  m.sents = a.sents.map(s => { const o = bs.get(s.id); if (!o) return s; const r = { ...s }; if (!r.ko && o.ko) r.ko = o.ko; if (o.nm) r.nm = true; return r; });
  m.names = { ...(older.names || {}), ...(newer.names || {}) };
  m.unstars = maxTs(a.unstars, b.unstars);
  const st = maxTs(a.stars, b.stars);
  for (const k of Object.keys(st)) if ((m.unstars[k] || 0) >= st[k]) delete st[k];
  m.stars = st;
  m.delNotes = maxTs(a.delNotes, b.delNotes);
  const notes = new Map();
  for (const n of [...(a.notes || []), ...(b.notes || [])]) {
    if (m.delNotes[n.id]) continue;
    const o = notes.get(n.id);
    const score = x => (x.state === 'done' ? 2e13 : 0) + (x.at || x.created || 0);
    if (!o || score(n) > score(o)) notes.set(n.id, n);
  }
  m.notes = [...notes.values()].sort((x, y) => x.created - y.created);
  m.review = { ...(a.review || {}) };
  for (const [k, v] of Object.entries(b.review || {})) if (!m.review[k] || (v.at || 0) > (m.review[k].at || 0)) m.review[k] = v;
  if ((b.posAt || 0) > (a.posAt || 0)) { m.pos = b.pos; m.posAt = b.posAt; } else { m.pos = a.pos; m.posAt = a.posAt; }
  m.upd = Math.max(a.upd || 0, b.upd || 0);
  m.drive = a.drive || b.drive;
  return m;
}
const same = (x, y) => JSON.stringify(forDrive(x)) === JSON.stringify(forDrive(y));

let running = null;
/**
 * Two-way sync of every lesson that is on Drive. `send` = lesson ids to upload for the first time.
 * onLesson(id) is called for lessons that changed locally. Returns {pulled, pushed, added}.
 */
export function syncAll({ send: send0 = [], onStatus, onLesson } = {}) {
  let send = send0;
  if (running) return running;
  running = (async () => {
    const res = { pulled: 0, pushed: 0, added: 0, removed: 0 };
    onStatus?.('Drive 확인 중…');
    const remote = await drive.listLessons();
    const local = new Map((await lessons.all()).map(l => [l.id, l]));
    // every lesson made on this device goes to Drive too (audio lessons with their audio, video lessons as script only)
    send = [...new Set([...send, ...[...local.values()].filter(l => !l.drive?.json && !remote.get(l.id)?.lesson).map(l => l.id)])];
    // first-time sends: audio first, then JSON
    for (const id of send) {
      const L = local.get(id); if (!L || remote.get(id)?.lesson) continue;
      const e = remote.get(id) || {};
      if (!e.media && L.kind === 'audio') {
        const blob = await media.get(id);
        if (blob) { onStatus?.(`오디오 올리는 중… ${(blob.size / 1048576).toFixed(0)}MB`); e.media = await drive.putMedia(id, L.mediaName || `${L.title}.webm`, blob); }
      }
      remote.set(id, e);
    }
    for (const [id, e] of remote) {
      const L = local.get(id);
      let R = null;
      if (e.lesson && (!L?.drive?.mod || L.drive.mod !== e.lesson.modifiedTime)) { onStatus?.('레슨 받는 중…'); R = await drive.getJSON(e.lesson.id); }
      if (!e.lesson && !send.includes(id)) continue;   // orphan media
      const M = R ? merge(L, R) : { ...L };
      M.drive = { ...(L?.drive || {}), json: e.lesson?.id || L?.drive?.json, media: e.media?.id || L?.drive?.media, mediaSize: e.media?.size || L?.drive?.mediaSize, mod: L?.drive?.mod };
      const needPush = !e.lesson || (R ? !same(M, R) : (L.upd || 0) > (L.drive?.pushed || 0));
      if (needPush) {
        onStatus?.(`올리는 중… ${M.title}`);
        const f = await drive.putJSON(id, M.title, forDrive(M), e.lesson?.id);
        M.drive.json = f.id; M.drive.mod = f.modifiedTime; M.drive.pushed = M.upd || Date.now(); res.pushed++;
      } else if (e.lesson) { M.drive.mod = e.lesson.modifiedTime; M.drive.pushed = Math.max(M.drive.pushed || 0, M.upd || 0); }
      if (!L) res.added++; else if (R && !same(M, L)) res.pulled++;
      if (!L || JSON.stringify(M) !== JSON.stringify(L)) { await lessons.put(M); onLesson?.(id, M); }
    }
    // lessons deleted on another device: their Drive file is gone (trashed), so drop the local copy too
    for (const [id, L] of local) {
      if (!L.drive?.json || remote.get(id)?.lesson || send.includes(id)) continue;
      await lessons.del(id); await media.del(id); res.removed++; onLesson?.(id, null);
    }
    onStatus?.('');
    return res;
  })().finally(() => { running = null; });
  return running;
}
export const isSyncing = () => !!running;
