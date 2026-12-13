// Google Drive (drive.file scope): the app only sees files it created itself.
// Layout: one folder "Listening Lab"; per lesson a JSON file (appProperties kind=lesson, lid=<id>)
// and an audio file (kind=media, lid=<id>).
import { settings } from './store.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Listening Lab';
const DEFAULT_CLIENT_ID = '720768358278-s3dtqlsqvqivla5ha281g88fi1ee7tei.apps.googleusercontent.com'; // public OAuth client id (not a secret)
const API = 'https://www.googleapis.com/drive/v3/files';
const UP = 'https://www.googleapis.com/upload/drive/v3/files';

const clientId = () => settings.get('clientId', '') || DEFAULT_CLIENT_ID;
let tok = settings.get('driveTok', null);   // {t, exp} — 1-hour access token, drive.file only

export const signedIn = () => !!(tok && Date.now() < tok.exp - 60000);
export const everSignedIn = () => settings.get('driveOn', false);

let gisP = null;
function loadGIS() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  gisP ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => res(); s.onerror = () => { gisP = null; rej(new Error('Google 로그인 스크립트를 불러오지 못했어요.')); };
    document.head.append(s);
  });
  return gisP;
}
// Call from a click (the sign-in popup needs a user gesture).
export async function signIn() {
  if (signedIn()) return tok.t;
  await loadGIS();
  return new Promise((resolve, reject) => {
    const c = google.accounts.oauth2.initTokenClient({
      client_id: clientId(), scope: SCOPE,
      callback: r => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        tok = { t: r.access_token, exp: Date.now() + r.expires_in * 1000 };
        settings.set('driveTok', tok); settings.set('driveOn', true);
        resolve(tok.t);
      },
      error_callback: e => reject(new Error(e.type === 'popup_closed' ? '로그인 창이 닫혔어요.' : (e.type || '로그인 실패'))),
    });
    c.requestAccessToken({ prompt: '' });
  });
}
export class DriveError extends Error { constructor(m, code) { super(m); this.code = code; } }
async function api(url, opts = {}) {
  if (!signedIn()) throw new DriveError('Google 로그인이 필요해요.', 'auth');
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${tok.t}`, ...(opts.headers || {}) } });
  if (r.status === 401) { tok = null; settings.set('driveTok', null); throw new DriveError('Google 로그인이 만료됐어요.', 'auth'); }
  if (!r.ok) throw new DriveError(`Drive 오류 ${r.status}: ${(await r.text()).slice(0, 160)}`, 'http');
  return r;
}

let folderP = null;
async function folder() {
  folderP ||= (async () => {
    const q = encodeURIComponent(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const r = await (await api(`${API}?q=${q}&orderBy=createdTime&fields=files(id)`)).json();
    if (r.files.length) return r.files[0].id;
    const c = await (await api(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) })).json();
    return c.id;
  })().catch(e => { folderP = null; throw e; });
  return folderP;
}

/** -> Map lid -> {lesson:{id,modifiedTime}, media:{id,size,name}} */
export async function listLessons() {
  const p = await folder();
  const q = encodeURIComponent(`'${p}' in parents and trashed=false`);
  const out = new Map();
  let pageToken = '';
  do {
    const r = await (await api(`${API}?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,size,modifiedTime,appProperties)${pageToken ? '&pageToken=' + pageToken : ''}`)).json();
    for (const f of r.files) {
      const ap = f.appProperties || {}; if (!ap.lid || !ap.kind) continue;
      const e = out.get(ap.lid) || {}; e[ap.kind] = { id: f.id, modifiedTime: f.modifiedTime, size: +f.size || 0, name: f.name }; out.set(ap.lid, e);
    }
    pageToken = r.nextPageToken || '';
  } while (pageToken);
  return out;
}

export async function getJSON(id) { return (await api(`${API}/${id}?alt=media`)).json(); }

/** Create or overwrite a lesson JSON. -> {id, modifiedTime} */
export async function putJSON(lid, title, obj, id) {
  const body = JSON.stringify(obj);
  if (id) return (await api(`${UP}/${id}?uploadType=media&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })).json();
  const p = await folder();
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: `${title}.lesson.json`, parents: [p], mimeType: 'application/json', appProperties: { lid, kind: 'lesson' } })], { type: 'application/json' }));
  form.append('file', new Blob([body], { type: 'application/json' }));
  return (await api(`${UP}?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', body: form })).json();
}

export async function putMedia(lid, name, blob) {
  const p = await folder();
  const init = await api(`${UP}?uploadType=resumable&fields=id,size`, {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'audio/webm' },
    body: JSON.stringify({ name, parents: [p], appProperties: { lid, kind: 'media' } }),
  });
  const loc = init.headers.get('Location');
  if (!loc) throw new DriveError('업로드 주소를 받지 못했어요.', 'http');
  const r = await fetch(loc, { method: 'PUT', body: blob });
  if (!r.ok) throw new DriveError(`업로드 실패 ${r.status}`, 'http');
  return r.json();
}

/** Download a file as a Blob, reporting progress 0..1. */
export async function getBlob(id, size, onProgress) {
  const r = await api(`${API}/${id}?alt=media`);
  const total = +r.headers.get('Content-Length') || size || 0;
  if (!r.body || !total) return r.blob();
  const reader = r.body.getReader(); const parts = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(Math.min(1, got / total)); }
  return new Blob(parts, { type: r.headers.get('Content-Type') || 'audio/webm' });
}

export async function trash(id) { await api(`${API}/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
