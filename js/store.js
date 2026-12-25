// Boards on this device (IndexedDB). Separate from the older 'lycan' database that holds the paper,
// so an old tab can never block it and nothing already saved is touched.
const NAME = 'lycan-boards'; let dbp;
const open = () => dbp ||= new Promise((res, rej) => { const r = indexedDB.open(NAME, 1); r.onupgradeneeded = () => r.result.createObjectStore('boards', { keyPath: 'id' }); r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; res(r.result); }; r.onerror = () => { dbp = null; rej(r.error); }; });
async function tx(mode, fn) { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('boards', mode), q = fn(t.objectStore('boards')); t.oncomplete = () => res(q?.result); t.onerror = t.onabort = () => rej(t.error); }); }
export const putBoard = b => tx('readwrite', s => s.put(b));
export const getBoard = id => tx('readonly', s => s.get(id));
export const deleteBoard = id => tx('readwrite', s => s.delete(id));
export async function listBoards() {
  const d = await open(); return new Promise((res, rej) => { const out = [], q = d.transaction('boards').objectStore('boards').openCursor(); q.onerror = () => rej(q.error); q.onsuccess = () => { const c = q.result; if (!c) return res(out.sort((a, b) => b.created - a.created)); const { id, title, created, updated, defense, tutor, folderId, dirty } = c.value; out.push({ id, title, created, updated, defense, tutor: !!tutor, folderId, dirty }); c.continue(); }; });
}
/** Any board, from any version of Lycan -> the current shape. Only adds what is missing. */
export function upgrade(b) {
  b.ops = (b.ops || []).filter(o => o && o.t && (o.t !== 'path' || o.pts?.length)); b.strokes ||= []; b.images ||= []; b.history ||= []; b.created ||= Date.now(); b.updated ||= b.created; b.title ||= 'Board'; if (b.tutor) b.tutor.notes ||= [];
  b.steps = b.steps?.length ? b.steps : b.ops.length ? [{ say: '', ops: b.ops.slice() }] : []; return b;
}
/** Bring in boards that the first version kept in localStorage. The originals stay where they are. */
export async function importOld(ls) {
  if (ls.get('importedBoards', false)) return 0; const old = Object.values(ls.get('boards', {}) || {}); let n = 0;
  for (const b of old) if (b?.id && b.ops?.length && !(await getBoard(b.id))) { await putBoard(upgrade({ ...b, dirty: true })); n++; }
  ls.set('importedBoards', true); return n;
}
/** Wait for a pause, then save once. flush() saves immediately. */
export function debounced(fn, ms) { let t = null; const run = () => { if (t == null) return; clearTimeout(t); t = null; return fn(); }; return { call() { clearTimeout(t); t = setTimeout(run, ms); }, flush: run, get waiting() { return t != null; } }; }
