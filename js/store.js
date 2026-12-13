// Lessons live in this browser's IndexedDB (sync to Google Drive comes in M3).
const DB = 'listening-lab', VER = 1;
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('lessons', { keyPath: 'id' }); d.createObjectStore('media'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const r = fn(s); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); });
}
export const lessons = {
  all: async () => (await tx('lessons', 'readonly', s => s.getAll())) || [],
  get: id => tx('lessons', 'readonly', s => s.get(id)),
  put: l => tx('lessons', 'readwrite', s => s.put(l)),
  del: id => tx('lessons', 'readwrite', s => s.delete(id)),
};
export const media = {
  get: id => tx('media', 'readonly', s => s.get(id)),
  put: (id, blob) => tx('media', 'readwrite', s => s.put(blob, id)),
  del: id => tx('media', 'readwrite', s => s.delete(id)),
};
// Debounced lesson saver
const timers = {};
export function saveSoon(lesson, ms = 600) { clearTimeout(timers[lesson.id]); timers[lesson.id] = setTimeout(() => lessons.put(lesson), ms); }

export const settings = {
  get(k, d) { try { const v = localStorage.getItem('ll.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('ll.' + k, JSON.stringify(v)); },
};
