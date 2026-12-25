// Optional Google Drive copy of each board. Signing in needs a tap, so background saves never open a popup.
const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3', FOLDER = 'application/vnd.google-apps.folder', JS = { 'Content-Type': 'application/json' };
let tok = null, exp = 0, rootId = null, lib;
export const signedIn = () => !!tok && Date.now() < exp - 60000;
export class NeedSignIn extends Error { constructor() { super('Sign in to Google Drive again'); } }
const loadLib = () => lib ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = res; s.onerror = () => { lib = null; rej(new Error('Google sign-in could not load. Check your connection.')); }; document.head.append(s); });
export const warmUp = () => loadLib().catch(() => {});
export async function signIn(clientId) {
  if (!clientId) throw new Error('Paste your Google Client ID first'); if (signedIn()) return; await loadLib();
  await new Promise((res, rej) => google.accounts.oauth2.initTokenClient({ client_id: clientId, scope: 'https://www.googleapis.com/auth/drive.file', callback: r => { if (r.error) return rej(new Error(r.error_description || r.error)); tok = r.access_token; exp = Date.now() + r.expires_in * 1000; res(); }, error_callback: e => rej(new Error(e.type === 'popup_failed_to_open' ? 'The sign-in window was blocked. Tap Connect again.' : 'Google sign-in was closed')) }).requestAccessToken({ prompt: '' }));
}
async function api(url, opt = {}) {
  if (!signedIn()) throw new NeedSignIn(); const r = await fetch(url, { ...opt, headers: { ...opt.headers, Authorization: 'Bearer ' + tok }, signal: AbortSignal.timeout?.(60000) });
  if (r.status === 401) { tok = null; throw new NeedSignIn(); }
  if (!r.ok) { let m = 'Drive error ' + r.status; try { m = (await r.json()).error.message; } catch {} throw Object.assign(new Error(m), { status: r.status }); }
  return r.status === 204 ? null : r.json();
}
const q = s => encodeURIComponent(s);
async function root() {
  if (rootId) return rootId; const j = await api(`${API}/files?q=${q(`name='Lycan Whiteboards' and mimeType='${FOLDER}' and trashed=false and 'root' in parents`)}&fields=files(id)`);
  return rootId = j.files[0]?.id || (await api(`${API}/files?fields=id`, { method: 'POST', headers: JS, body: JSON.stringify({ name: 'Lycan Whiteboards', mimeType: FOLDER }) })).id;
}
/** Drive allows 124 bytes for a property's name plus value. */
export function clip(s, max = 100) { let o = '', n = 0; for (const c of String(s || '')) { n += new TextEncoder().encode(c).length; if (n > max) break; o += c; } return o; }
export async function save(b) {
  const r = await root(), name = `${new Date(b.created).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')} — ${(b.title || 'Board').replace(/[\\/:*?"<>|]/g, '').slice(0, 60)}`;
  const meta = { name, appProperties: { lycan: 'board', boardId: b.id, created: String(b.created), updated: String(b.updated), title: clip(b.title), defense: b.defense ? '1' : '' } };
  if (b.folderId) { try { await api(`${API}/files/${b.folderId}`, { method: 'PATCH', headers: JS, body: JSON.stringify(meta) }); } catch (e) { if (e.status !== 404) throw e; b.folderId = b.fileId = undefined; } }
  if (!b.folderId) b.folderId = (await api(`${API}/files?fields=id`, { method: 'POST', headers: JS, body: JSON.stringify({ ...meta, mimeType: FOLDER, parents: [r] }) })).id;
  b.fileId ||= (await api(`${API}/files?fields=id`, { method: 'POST', headers: JS, body: JSON.stringify({ name: 'board.json', mimeType: 'application/json', parents: [b.folderId] }) })).id;
  const { dirty, ...data } = b; await api(`${UP}/files/${b.fileId}?uploadType=media`, { method: 'PATCH', headers: JS, body: JSON.stringify(data) });
  return { folderId: b.folderId, fileId: b.fileId };
}
export async function list() {
  const j = await api(`${API}/files?q=${q(`'${await root()}' in parents and mimeType='${FOLDER}' and trashed=false`)}&fields=files(id,name,appProperties,createdTime)&pageSize=1000&orderBy=createdTime desc`);
  return j.files.map(f => { const a = f.appProperties || {}; return { folderId: f.id, id: a.boardId, title: a.title || f.name, created: +a.created || Date.parse(f.createdTime), updated: +a.updated || 0, defense: !!a.defense }; });
}
export async function load(folderId) {
  const j = await api(`${API}/files?q=${q(`'${folderId}' in parents and name='board.json' and trashed=false`)}&fields=files(id)`); if (!j.files.length) throw new Error('This board is missing from Drive');
  return { ...(await api(`${API}/files/${j.files[0].id}?alt=media`)), folderId, fileId: j.files[0].id };
}
/** Move to Drive's trash, where it can still be restored for 30 days. */
export const trash = folderId => api(`${API}/files/${folderId}`, { method: 'PATCH', headers: JS, body: JSON.stringify({ trashed: true }) }).catch(e => { if (e.status !== 404) throw e; });
