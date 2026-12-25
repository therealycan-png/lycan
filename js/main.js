import * as AI from './ai.js';
import { LessonStream, cleanStep } from './lesson.js';
import { W, THEMES, colour, opBox, imageBox, boardBox, drawOp, drawStroke, drawBoard, loadImages, forgetImages, renderArea } from './board.js';
import { History, addPoint, eraseAt, strokeBox, overlaps } from './ink.js';
import { pickNotes, renderMarkdown, cleanNote } from './notes.js';
import { tutorPrompt, TUTOR_CHECK, cleanExtra, applyTurn } from './tutor.js';
import * as Store from './store.js';
import * as Drive from './drive.js';
import { encodePicture, toBase64, toWav } from './snapshot.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const wait = ms => new Promise(r => setTimeout(r, ms)), uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), buzz = () => navigator.vibrate?.(10);
const setStatus = s => { if ($('#status').textContent !== s) $('#status').textContent = s; };

// ================= State =================
let board = null, hist = null, theme = THEMES[LS.get('theme', 'dark')] || THEMES.dark;
let job = null;              // the AI request in flight: {ctl}
let attach = null;           // {kind:'photo'|'area', mime, data, kb, w, h}
let inkDirty = false, viewOff = false; // unseen ink on the board / user removed the automatic picture
const P = { queue: [], open: false, on: false, paused: false, id: 0, cur: null, replay: null, rest: [] }; // rest = ops of the current step not on the board yet
/** The board as it will look once the running explanation has finished. This is what gets saved. */
function whole(b) {
  if (b !== board || !P.on) return { ...b }; if (P.replay) return { ...b, ops: P.replay }; const last = b.steps.at(-1), steps = b.steps.slice(0, -1);
  if (last) steps.push({ ...last, ops: [...last.ops, ...P.rest] }); return { ...b, ops: [...b.ops, ...P.rest, ...P.queue.flatMap(s => s.ops)], steps: [...steps, ...P.queue] };
}
const busy = () => !!job || P.on;
const hasContent = b => !!b && (b.ops.length || b.strokes.length || b.images.length);

// ================= Canvas and camera =================
const wrap = $('#wrap'), base = $('#base'), live = $('#live'), bctx = base.getContext('2d'), lctx = live.getContext('2d');
const TOP = 76; let vw = 1, vh = 1, dpr = 1, fit = 1, offX = 0, rect = { left: 0, top: 0 };
const cam = { x: 0, y: 0, z: 1 }; let follow = true, ext = null, baseDirty = true, liveDirty = true, raf = 0;
const S = () => fit * cam.z;
const toBoard = (x, y) => [(x - offX) / S() + cam.x, y / S() + cam.y];
const view = () => { const [x0, y0] = toBoard(0, 0), [x1, y1] = toBoard(vw, vh); return { x0, y0, x1, y1 }; };
const extent = () => ext ||= (hasContent(board) && boardBox(board)) || { x0: 0, y0: 0, x1: W, y1: 0 };
function clampCam() {
  const e = extent(), s = S(); offX = Math.max(0, (vw - W * s) / 2);
  cam.x = clamp(cam.x, Math.min(0, e.x0 - 16 + offX / s), Math.max(0, Math.max(W, e.x1 + 16) - (vw - offX) / s));
  const lo = Math.min(0, e.y0) - TOP / s; cam.y = clamp(cam.y, lo, Math.max(lo, e.y1 - 120 / s));
}
function resize() {
  const r = wrap.getBoundingClientRect(); if (!r.width || !r.height) return; rect = r; vw = r.width; vh = r.height; dpr = Math.min(2, devicePixelRatio || 1);
  for (const c of [base, live]) { const w = Math.round(vw * dpr), h = Math.round(vh * dpr); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } c.style.width = vw + 'px'; c.style.height = vh + 'px'; }
  fit = Math.min(vw / W, clamp(vh / 620, 1, 1.6)); clampCam(); if (stick) { const o = board?.ops.filter(o => !o.ask).at(-1); if (o) { cam.y = 1e9; clampCam(); cam.y = Math.max(Math.min(0, extent().y0) - TOP / S(), opBox(o).y1 + 24 / S() - vh / S()); } } stick = false; // show the drawing, not the question that the card repeats
  paint(true); placeAsk();
}
let rsT; new ResizeObserver(() => { clearTimeout(rsT); rsT = setTimeout(resize, 60); }).observe(wrap);
/** Ask for a repaint on the next frame; `all` also redraws the settled layer. */
function paint(all) { if (all) baseDirty = true; liveDirty = true; raf ||= requestAnimationFrame(frame); }
const place = c => c.setTransform(S() * dpr, 0, 0, S() * dpr, (offX - cam.x * S()) * dpr, -cam.y * S() * dpr);
const wipe = c => { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, base.width, base.height); place(c); };
function frame() {
  raf = 0; if (baseDirty) { baseDirty = false; wipe(bctx); if (board) drawBoard(bctx, board, theme, view()); }
  if (!liveDirty) return; liveDirty = false; wipe(lctx);
  if (P.cur) drawOp(lctx, P.cur.op, P.cur.p, theme);
  if (act?.stroke) drawStroke(lctx, act.stroke, theme);
  if (act?.mode === 'erase') { lctx.strokeStyle = colour('white', theme); lctx.lineWidth = 1 / S(); lctx.beginPath(); lctx.arc(act.x, act.y, eraseR(), 0, 7); lctx.stroke(); }
  if (sel) { lctx.strokeStyle = colour('yellow', theme); lctx.lineWidth = 2 / S(); lctx.setLineDash([8 / S(), 6 / S()]); lctx.beginPath(); sel.pts.forEach((v, i) => { if (i % 2) lctx.lineTo(sel.pts[i - 1], v); }); if (sel.area) lctx.closePath(); lctx.stroke(); lctx.setLineDash([]); }
}
/** Add one finished item to the settled layer without redrawing everything. */
function stamp(fn) { ext = null; if (!baseDirty) { place(bctx); fn(bctx); } }
function userMoved() { follow = false; $('#follow').hidden = !P.on; }
$('#follow').onclick = () => { follow = true; $('#follow').hidden = true; };
function keepInView(b, ease = 1, extra = .25) {
  const s = S(), low = cam.y + (vh - (document.body.classList.contains('capped') ? 130 : 48)) / s, top = cam.y + TOP / s; let to = cam.y;
  if (b.y1 > low) to = Math.min(b.y0 - TOP / s, cam.y + b.y1 - low + vh * extra / s); else if (b.y0 < top) to = b.y0 - TOP / s - 16;
  let tx = cam.x; const left = toBoard(0, 0)[0], right = toBoard(vw, 0)[0]; if (b.x1 > right) tx += b.x1 - right + 16; if (b.x0 < left || b.x1 - b.x0 > right - left) tx = cam.x + b.x0 - left - 16;
  const dy = to - cam.y, dx = cam.z > 1.02 ? tx - cam.x : 0; if (Math.abs(dy) > .5 || Math.abs(dx) > .5) { cam.y += dy * ease; cam.x += dx * ease; paint(true); return true; } return false;
}

// ================= Pen, eraser, lasso, pan =================
const COLOURS = ['white', 'yellow', 'red', 'blue', 'green'], WIDTHS = { pen: [2.5, 4, 7], mark: [14, 22, 32] };
let penAt = -1e9, tool = 'hand', act = null, sel = null, penSeen = LS.get('penSeen', false), pinch = null; const ptr = new Map();
const inkSet = LS.get('ink', { pen: { c: 'white', w: 4 }, mark: { c: 'yellow', w: 22 } }), eraseR = () => 12 / S();
const xy = e => toBoard(e.clientX - rect.left, e.clientY - rect.top);
function setTool(t, tap) {
  const again = tap && tool === t; tool = t; wrap.dataset.tool = t; $$('.tool').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t));
  if (t !== 'lasso') { sel = null; placeAsk(); paint(); }
  $('#inkpop').hidden = !(again && WIDTHS[t] && $('#inkpop').hidden); if (!$('#inkpop').hidden) inkPop();
  if (tap && !again && t !== 'hand' && !busy()) setStatus({ pen: 'Write anywhere. Tap the pen again for colours. Two fingers move the board.', mark: 'Highlight anything. Tap again for colours.', erase: 'Rub out your own marks.', lasso: 'Circle something to ask about it.' }[t]);
}
function inkPop() {
  const s = inkSet[tool], press = v => ` aria-pressed="${v}"`;
  $('#swatches').innerHTML = COLOURS.map(c => `<button data-c="${c}" aria-label="${c === 'white' ? 'default' : c} colour"${press(s.c === c)}><i style="background:${theme[c]}"></i></button>`).join('');
  $('#widths').innerHTML = WIDTHS[tool].map((w, i) => `<button data-w="${w}" aria-label="${['thin', 'medium', 'thick'][i]} line"${press(s.w === w)}><i style="width:${6 + i * 6}px;height:${6 + i * 6}px"></i></button>`).join('');
}
$('#inkpop').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.c) inkSet[tool].c = b.dataset.c; else inkSet[tool].w = +b.dataset.w; LS.set('ink', inkSet); inkPop(); };
$$('.tool').forEach(b => b.onclick = () => setTool(b.dataset.tool, true));

live.addEventListener('pointerdown', e => {
  const pen = e.pointerType === 'pen', touch = e.pointerType === 'touch', rubber = pen && (e.button === 5 || e.button === 2 || (e.buttons & 34)); // eraser tip or side button
  if ((e.button > 0 && !rubber) || !board) return; rect = wrap.getBoundingClientRect(); $('#inkpop').hidden = true; if (document.activeElement === $('#q')) $('#q').blur();
  if (touch && (act?.pen || performance.now() - penAt < 400)) return; // resting palm
  if (pen) penAt = performance.now();
  if (pen && !penSeen) { penSeen = true; LS.set('penSeen', true); }
  if (pen && tool === 'hand' && !rubber) setTool('pen');
  if (pen) { ptr.clear(); pinch = null; if (act) { undoErase(); act = null; } }
  try { live.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptr.size === 2) { undoErase(); act = null; const [a, b] = [...ptr.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: cam.z, at: toBoard((a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top) }; paint(); return; }
  if (ptr.size > 2) return;
  const f = LS.get('finger', 'auto'), draws = rubber || tool !== 'hand' && (!touch || f === 'always' || (f === 'auto' && !penSeen)), [x, y] = xy(e);
  if (!draws) act = { mode: 'pan', id: e.pointerId, sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y };
  else if (rubber || tool === 'erase') { act = { mode: 'erase', id: e.pointerId, pen, x, y, del: [] }; rub(x, y); }
  else if (tool === 'lasso') { sel = { pts: [x, y] }; placeAsk(); act = { mode: 'lasso', id: e.pointerId, pen }; }
  else { act = { mode: 'ink', id: e.pointerId, pen, stroke: { id: uid(), tool, c: inkSet[tool].c, w: inkSet[tool].w, pts: [] } }; addPoint(act.stroke, x, y); $('#empty').hidden = true; }
  paint();
});
function rub(x, y) { // check along the whole swipe, so a fast one cannot jump over a line
  const r = eraseR(), x0 = act.x, y0 = act.y, n = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / r)); let hit = 0; for (let i = 1; i <= n; i++) hit += eraseAt(board, x0 + (x - x0) * i / n, y0 + (y - y0) * i / n, r, act.del); act.x = x; act.y = y; if (hit) { ext = null; paint(true); }
}
live.addEventListener('pointermove', e => {
  const q = ptr.get(e.pointerId); if (!q) return; q.x = e.clientX; q.y = e.clientY;
  if (pinch && ptr.size >= 2) {
    const [a, b] = [...ptr.values()]; cam.z = clamp(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, .5, 4); offX = Math.max(0, (vw - W * S()) / 2);
    cam.x = pinch.at[0] - ((a.x + b.x) / 2 - rect.left - offX) / S(); cam.y = pinch.at[1] - ((a.y + b.y) / 2 - rect.top) / S(); clampCam(); userMoved(); placeAsk(); return paint(true);
  }
  if (!act || act.id !== e.pointerId) return;
  if (act.mode === 'pan') { if (!act.moved && Math.hypot(e.clientX - act.sx, e.clientY - act.sy) < 4) return; act.moved = true; cam.x = act.cx - (e.clientX - act.sx) / S(); cam.y = act.cy - (e.clientY - act.sy) / S(); clampCam(); userMoved(); placeAsk(); return paint(true); }
  const list = e.getCoalescedEvents?.() || [];
  for (const c of list.length ? list : [e]) { const [x, y] = xy(c); if (act.mode === 'ink') addPoint(act.stroke, x, y, .6 / cam.z); else if (act.mode === 'lasso') addPoint(sel, x, y, 3); else rub(x, y); }
  paint();
});
function undoErase() { if (act?.mode === 'erase' && act.del.length) { for (const d of [...act.del].reverse()) board[d.list].splice(d.at, 0, d.item); ext = null; paint(true); } if (act?.mode === 'lasso') { sel = null; placeAsk(); } }
function lift(e) {
  const had = ptr.delete(e.pointerId); if (!had) return; if (e.pointerType === 'pen') penAt = performance.now(); if (pinch) { if (ptr.size < 2) pinch = null; act = null; return; }
  if (!act || act.id !== e.pointerId) return; const a = act; act = null;
  if (a.mode === 'ink' && (e.type === 'pointerup' || a.pen)) { hist.add('strokes', a.stroke); if (a.stroke.tool === 'mark') { ext = null; baseDirty = true; } else stamp(c => drawStroke(c, a.stroke, theme)); edited(); }
  if (a.mode === 'erase' && a.del.length) { hist.push({ add: [], del: a.del }); edited(); }
  if (a.mode === 'lasso') { const b = strokeBox({ pts: sel.pts, w: 24 }); if ((b.x1 - b.x0) * S() < 48 && (b.y1 - b.y0) * S() < 48) sel = null; else sel.area = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }; placeAsk(); }
  if (!hasContent(board)) $('#empty').hidden = false; paint();
}
live.addEventListener('pointerup', lift); live.addEventListener('pointercancel', lift);
for (const t of ['touchstart', 'touchmove']) live.addEventListener(t, e => e.preventDefault(), { passive: false }); // Safari: no scrolling, callouts or Scribble on the board
live.addEventListener('contextmenu', e => e.preventDefault());
live.addEventListener('wheel', e => { e.preventDefault(); if (e.ctrlKey) { const at = xy(e); cam.z = clamp(cam.z * Math.exp(-e.deltaY / 200), .5, 4); offX = Math.max(0, (vw - W * S()) / 2); cam.x = at[0] - (e.clientX - rect.left - offX) / S(); cam.y = at[1] - (e.clientY - rect.top) / S(); } else { cam.x += e.deltaX / S(); cam.y += e.deltaY / S(); } clampCam(); userMoved(); placeAsk(); paint(true); }, { passive: false });
const covered = (b, a) => { const w = Math.min(b.x1, a.x1) - Math.max(b.x0, a.x0), h = Math.min(b.y1, a.y1) - Math.max(b.y0, a.y0); return w > 0 && h > 0 ? w * h / (((b.x1 - b.x0) * (b.y1 - b.y0)) || 1) : 0; };
function selected() { const a = sel?.area; if (!a) return []; const out = []; for (const list of ['strokes', 'images']) for (let i = board[list].length - 1; i >= 0; i--) { const it = board[list][i]; if (covered(list === 'images' ? imageBox(it) : strokeBox(it), a) > .7) out.push({ list, item: it, at: i }); } return out; }
$('#delArea').onclick = () => { const del = selected(); if (!del.length) return; buzz(); for (const d of del) board[d.list].splice(d.at, 1); hist.push({ add: [], del }); sel = null; ext = null; placeAsk(); paint(true); edited(); $('#empty').hidden = !!hasContent(board); setStatus('Deleted. Undo brings it back.'); };
function placeAsk() { const b = $('#selbar'); $('#delArea').hidden = !selected().length; if (!sel?.area) { b.hidden = true; return; } b.hidden = false; const s = S(), w = b.offsetWidth; b.style.left = clamp(((sel.area.x0 + sel.area.x1) / 2 - cam.x) * s + offX - w / 2, 8, Math.max(8, vw - w - 8)) + 'px'; b.style.top = clamp((sel.area.y1 - cam.y) * s + 8, TOP, vh - 52) + 'px'; }
$('#askArea').onclick = async () => { if (!sel?.area) return; buzz(); try { attach = { kind: 'area', ...(await encodePicture(renderArea(board, theme, sel.area, 1280))) }; sel = null; placeAsk(); paint(); showAttach(); $('#q').focus(); } catch (e) { setStatus('Could not copy that area: ' + e.message); } };

function edited() { inkDirty = board.strokes.length + board.images.length > 0; viewOff = false; touch(); syncUI(); }
const redoUndo = f => () => { if (act) return; if (hist?.[f]()) { ext = null; loadImages(board).then(() => paint(true)); paint(true); edited(); $('#empty').hidden = !!hasContent(board); } };
$('#bUndo').onclick = redoUndo('undo'); $('#bRedo').onclick = redoUndo('redo');
addEventListener('keydown', e => { if (e.key === 'Escape') { closeSheets(); return; } const k = e.key.toLowerCase(); if (!(e.ctrlKey || e.metaKey) || (k !== 'z' && k !== 'y') || /INPUT|TEXTAREA/.test(e.target.tagName) || $('.sheet.open')) return; e.preventDefault(); redoUndo(e.shiftKey || k === 'y' ? 'redo' : 'undo')(); });
// Camera or gallery. Without a touch screen there is only the file picker.
let picFor = '#fImg'; const choose = cam => { $('#picpop').hidden = true; const f = $(picFor); cam ? f.setAttribute('capture', 'environment') : f.removeAttribute('capture'); f.click(); };
const askSource = (btn, input) => () => { const m = $('#picpop'), open = !m.hidden && picFor === input; picFor = input; $('#inkpop').hidden = true; if (!matchMedia('(pointer:coarse)').matches) return choose(false); m.hidden = open; if (open) return; const b = $(btn).getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight; m.style.left = clamp(b.left + b.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px'; m.style.top = (b.bottom + h + 16 < innerHeight ? b.bottom + 12 : b.top - h - 12) + 'px'; };
$('#pCam').onclick = () => choose(true); $('#pPick').onclick = () => choose(false);
addEventListener('pointerdown', e => { if (!$('#picpop').hidden && !e.target.closest('#picpop,#bImg,#bCam')) $('#picpop').hidden = true; }, true);
$('#bImg').onclick = askSource('#bImg', '#fImg');
$('#fImg').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; setStatus('Adding picture…');
  try {
    const p = await encodePicture(f, { cap: 8e5 }), v = extent(), w = Math.min(W - 60, p.w), it = { id: uid(), x: 30, y: hasContent(board) ? v.y1 + 32 : 24, w, h: p.h * w / p.w, data: p.data };
    hist.add('images', it); await loadImages(board); ext = null; $('#empty').hidden = true; follow = true; cam.x = 0; cam.y = it.y - (TOP + 8) / S(); clampCam(); paint(true); setTool('pen'); edited(); setStatus('Picture added. Write on it, or circle a part to ask about it.');
  } catch (err) { setStatus('Could not add that picture: ' + err.message); }
};

// ================= Speech =================
let voices = []; const TTS = 'speechSynthesis' in window; let muted = LS.get('muted', false);
function loadVoices() { voices = speechSynthesis.getVoices(); const v = LS.get('voice', ''); $('#voice').innerHTML = '<option value="">Default</option>' + voices.map(x => `<option${x.name === v ? ' selected' : ''}>${esc(x.name)}</option>`).join(''); }
if (TTS) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
let primed = false; function primeVoice() { if (TTS && !primed && !muted) { primed = true; speechSynthesis.speak(new SpeechSynthesisUtterance(' ')); } } // Safari needs the first use to follow a tap
const sentences = t => t.replace(/([.!?…]["')]?)\s+/g, '$1\n').split('\n').filter(x => x.trim());
async function timed(text, id) { const est = Math.max(600, text.split(/\s+/).length * 330 / (+LS.get('rate', 1) || 1)); for (let t = 0; t < est && id === P.id; t += 100) { await wait(100); if (P.paused) t -= 100; } }
let voiceDead = false;
/** Say one sentence. False means it was interrupted and should be repeated. */
async function utter(text, id) {
  const rate = +LS.get('rate', 1) || 1, est = Math.max(900, text.split(/\s+/).length * 330 / rate), t0 = performance.now(), u = new SpeechSynthesisUtterance(text), v = voices.find(x => x.name === LS.get('voice', '')); let done = false;
  if (v) { u.voice = v; u.lang = v.lang; } u.rate = rate; u.onend = () => { done = true; }; u.onerror = e => { if (!/cancel|interrupt/.test(e.error)) voiceDead = true; done = true; }; speechSynthesis.speak(u);
  while (!done) { if (id !== P.id) return true; if (P.paused || muted) { speechSynthesis.cancel(); return false; } await wait(60); const t = performance.now() - t0; if ((t > est && !speechSynthesis.speaking && !speechSynthesis.pending) || t > est * 4 + 8000) break; }
  return !voiceDead && !P.paused && !muted;
}
async function speak(text, id) {
  for (const part of sentences(text || '')) for (;;) { await waitPause(id); if (id !== P.id) return; if (!TTS || muted || voiceDead) { await timed(part, id); break; } if (await utter(part, id)) break; }
}

// ================= Playback =================
const waitPause = async id => { while (P.paused && id === P.id) await wait(80); };
const opMs = o => o.ask ? 0 : o.t === 'text' ? Math.min(2200, 120 + o.text.length * 35) : o.t === 'path' ? 900 : 600;
async function animOps(ops, step, id) {
  for (const op of ops) {
    if (id !== P.id) return; const D = opMs(op); let el = 0, last = performance.now(); P.cur = { op, p: 0 };
    while (el < D) { await new Promise(requestAnimationFrame); if (id !== P.id) return; const now = performance.now(); if (!P.paused) el += Math.min(100, now - last); last = now; P.cur.p = Math.min(1, el / D); if (follow && !act && !op.ask) keepInView(opBox(op), .18); paint(); }
    P.cur = null; P.rest.shift(); board.ops.push(op); step?.ops.push(op); stamp(c => drawOp(c, op, 1, theme)); paint();
  }
}
async function play() {
  if (P.on) return; P.on = true; const id = P.id; syncUI();
  while (id === P.id) {
    const s = P.queue.shift(); if (!s) { if (!P.open) break; await wait(50); continue; }
    let step = null; P.rest = s.ops.slice(); if (!P.replay) { step = { ...s, ops: [] }; board.steps.push(step); logStep(step); } else markLog(s._i);
    caption(s.say); await waitPause(id); await Promise.all([speak(s.say, id), animOps(s.ops, step, id)]); await waitPause(id); if (s.say) await wait(200);
  }
  if (id === P.id) endPlay();
}
function caption(t) { const short = innerHeight <= 480; if (short && t) setStatus(t); const on = !!t && !short && !document.body.classList.contains('open-panel'); $('#cap').hidden = !on; document.body.classList.toggle('capped', on); if (on) $('#cap').textContent = t; }
function endPlay(msg) {
  P.on = false; P.cur = null; P.paused = false; const re = P.replay; P.replay = null; if (re) { board.ops = re; ext = null; paint(true); }
  caption(''); $('#follow').hidden = true; markLog(-1); paint(); if (!re) touch(true); syncUI(); if (msg !== null) setStatus(msg || doneText());
}
const doneText = () => (board?.tutor?.ask ? 'Your turn' : 'Done') + (note.length ? '. ' + note.join('. ') : '');
function stopPlay(msg) { P.id++; P.queue = []; P.rest = []; P.open = false; if (TTS) speechSynthesis.cancel(); if (P.on) endPlay(msg); }
/** Put the rest of the explanation on the board at once. */
function finishNow() { const w = whole(board), q = P.replay ? [] : P.queue; P.id++; P.queue = []; P.rest = []; P.open = false; if (TTS) speechSynthesis.cancel(); if (!P.replay) { board.ops = w.ops; board.steps = w.steps; if (q.length) drawLog(); } P.cur = null; ext = null; paint(true); endPlay(null); }
function replay() {
  if (busy() || !board.steps.some(s => s.ops.length)) return; primeVoice(); P.replay = board.ops; board.ops = []; ext = null; follow = true; cam.x = 0; cam.y = -TOP / S(); paint(true);
  P.queue = board.steps.map((s, i) => ({ ...s, _i: i })); setStatus('Replaying'); play();
}
$('#bReplay').onclick = replay;
$('#bPause').onclick = () => { P.paused = !P.paused; syncUI(); };
$('#bMute').onclick = () => { muted = !muted; LS.set('muted', muted); if (muted && TTS) speechSynthesis.cancel(); syncUI(); };

// ================= Explanation panel =================
function logStep(s) { $('#log .hint')?.remove(); const add = (cls, t) => { const p = document.createElement('p'); p.className = cls; p.textContent = t; $('#log').append(p); return p; }; $$('#log .now').forEach(p => p.classList.remove('now')); if (s.q) add('q', s.q); const p = s.say ? add('now', s.say) : null; if (p) p.dataset.i = board.steps.length - 1; $('#log').scrollTop = 1e9; }
function markLog(i) { $$('#log p').forEach(p => { const on = p.dataset.i === String(i); p.classList.toggle('now', on); if (on) p.scrollIntoView({ block: 'nearest' }); }); }
function drawLog() { $('#log').innerHTML = ''; board.steps.forEach((s, i) => { const t = s.ops?.find(o => /^(Q|You): /.test(o.text || ''))?.text; const q = s.q || (!s.say && t); if (q) $('#log').insertAdjacentHTML('beforeend', `<p class="q">${esc(q.replace(/^(Q|You): /, ''))}</p>`); if (s.say) $('#log').insertAdjacentHTML('beforeend', `<p data-i="${i}">${esc(s.say)}</p>`); }); if (!$('#log').children.length) $('#log').innerHTML = '<p class="hint">What Lycan says is written here, so you can read it beside your work.</p>'; showTab('log'); }
function showTab(t) { const n = board?.tutor?.notes || []; $('#tabs').hidden = !n.length; $('#ptitle').hidden = !!n.length; if (!n.length) t = 'log'; $$('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === t)); $('#log').hidden = $('#plan').hidden = t !== 'log'; if (t === 'log') drawPlan(); const v = $('#notes'); v.hidden = t !== 'notes'; if (t === 'notes' && v.dataset.for !== board.id) { v.dataset.for = board.id; v.innerHTML = n.map(x => `<h3>${esc(x.name)}</h3>` + renderMarkdown(x.text.slice(0, 200000), 'Teach me')).join(''); v.scrollTop = 0; } }
$('#tabs').onclick = e => { const t = e.target.closest('button')?.dataset.tab; if (t) showTab(t); };
$('#notes').onclick = e => { const h = e.target.closest('[data-teach]')?.dataset.teach; if (h) tutorSay(`Teach me this part of my notes now: "${h}"`, h); };
function drawPlan() { const t = board?.tutor, el = $('#plan'); el.hidden = !t?.plan?.length || $('#log').hidden; if (el.hidden) return; el.innerHTML = `<div class="day">${t.plan.filter(p => p.s === 'done').length} of ${t.plan.length} topics done${t.total ? `, ${t.right || 0} of ${t.total} answers right` : ''}</div>` + t.plan.map((p, i) => `<button data-i="${i}" class="${p.s}"${p.s === 'now' ? ' aria-current="step"' : ''}><i></i><span>${esc(p.t)}</span><small>${{ done: 'done', now: 'now', todo: '' }[p.s]}</small></button>`).join(''); }
$('#plan').onclick = e => { const p = board.tutor?.plan?.[e.target.closest('button')?.dataset.i]; if (p) tutorSay(`Teach me this topic now: "${p.t}"`, p.t); };
/** Send a tutor button's message, unless an answer is on its way. */
function tutorSay(text, label) { if (busy()) return setStatus('Let Lycan finish first, or tap Stop.'); if (innerWidth <= 820) setPanel(false); ask(text, { label }); }

// ================= The tutor's question =================
const QUICK = [['Hint', 'Give me a hint, but not the answer.'], ['Explain another way', 'I don\'t get it yet. Explain it another way with a different drawing.'], ['Skip topic', 'Skip this topic and go on to the next one.']];
let turnKey = '', stick = false;
function renderTurn() {
  const t = board?.tutor, el = $('#turn'), show = !!t && !busy(), badge = $('#defbadge'); document.body.classList.toggle('tutoring', !!t); badge.hidden = !board?.defense && !t; const done = t?.plan?.filter(p => p.s === 'done').length || 0; badge.textContent = t ? 'Tutor' + (t.plan?.length ? ` ${done}/${t.plan.length}` : '') : 'Defense'; badge.classList.toggle('tut', !!t);
  if (el.hidden === show) stick = show; el.hidden = !show; if (!show) return; const k = board.id + JSON.stringify([t.ask, t.verdict, t.plan, board.history.length > 0]); if (k === turnKey) return; turnKey = k; drawPlan();
  const v = { right: 'Right', partly: 'Partly right', wrong: 'Not yet' }[t.verdict], fresh = !board.history.length;
  $('#turnQ').innerHTML = (v ? `<b class="${t.verdict}">${v}</b> ` : '') + esc(t.ask?.q || (fresh ? 'Ready when you are.' : 'Ready to go on?'));
  $('#choices').innerHTML = (t.ask?.choices || []).map((c, i) => `<button data-c="${i}"><b>${'ABCD'[i]}</b><span>${esc(c)}</span></button>`).join('');
  $('#quick').innerHTML = fresh ? '<button data-go="1" class="main">Start</button>' : (t.ask ? '' : '<button data-go="1" class="main">Continue</button>') + QUICK.slice(t.ask ? 0 : 1).map((q, i) => `<button data-q="${i + (t.ask ? 0 : 1)}">${q[0]}</button>`).join(''); el.scrollTop = 0;
}
$('#turn').onclick = e => { const b = e.target.closest('button'), t = board.tutor; if (!b || !t) return; buzz(); if (b.dataset.c) { const c = t.ask.choices[b.dataset.c], l = 'ABCD'[b.dataset.c]; tutorSay(`My answer: ${l}. ${c}`, `${l}. ${c}`); } else if (b.dataset.go) board.history.length ? tutorSay('Continue the lesson.', 'Continue') : startLesson(); else tutorSay(QUICK[b.dataset.q][1], QUICK[b.dataset.q][0]); };
const startLesson = () => { const t = board.tutor; ask(`Start tutoring me${t.goal ? ' on: ' + t.goal : ' on my notes'}. Make the plan, then teach the first small idea and ask me your first question.`, { label: t.goal || 'My notes' }); };

function setPanel(on) { document.body.classList.toggle('open-panel', on); $('#bPanel').setAttribute('aria-expanded', on); LS.set('panel_open', on); if (on) caption(''); }
$('#bPanel').onclick = () => setPanel(!document.body.classList.contains('open-panel')); $('#bPanelX').onclick = () => setPanel(false);

// ================= Prompts =================
const SYS = `You are Lycan, a warm, clear tutor who explains by talking while drawing on a board, step by step.
Return ONLY JSON: {"title": short board title, "steps":[{"say": spoken sentence(s), "ops":[drawing ops]}]}
Board coordinates: x from 0 to 720 (width), y from 0 downward. Use y from 0 to about 1600 for this answer; layout top-to-bottom, leave margins (x 30..690). Never overlap items.
Ops:
{"t":"text","x":..,"y":..,"text":"...","size":22-48,"c":color,"bold":bool,"ul":bool}  (y is top of text; use \\n for new lines; ~0.5*size px per character width, keep lines within the board)
{"t":"line","x1","y1","x2","y2","c","w"}  {"t":"arrow",same}  {"t":"rect","x","y","w2"(width),"h","c"}  {"t":"circle","x","y","r","c"}  {"t":"path","pts":[[x,y],...],"c"} (for curves/graphs, 10-60 points)
Colors: white, yellow, blue, red, green, pink, orange. Write math in plain readable form (x², √, ≤, σ, μ, Σ etc), never LaTeX.
Use 4-10 steps. Each "say" is 1-3 natural spoken sentences that match what is being drawn in that step. Draw headings, diagrams, labeled arrows, worked equations, boxes around key results. Be correct and concise.`;
function defSys() {
  const lv = $('#strict').value, pn = LS.get('panel', []).filter(x => x.n);
  const pan = pn.length ? `\n\nPANEL MEMBERS (role-play them, taking turns; label each question with the panelist's name, e.g. "${pn[0].n} asks:"). Base each persona ONLY on this description from the student; do not invent personal details or claim to know their real views:\n` + pn.map(x => `- ${x.n}: ${x.d || 'general research panelist'}`).join('\n') : '';
  return pan + `\n\nDEFENSE MODE: You are a ${lv} on a research defense panel. The student's paper is attached. Your job is to rehearse their defense: ask probing panel questions about the research problem, gaps, hypotheses, methodology, sampling, variables, instruments, validity/reliability, statistical test choice, assumptions, results interpretation, limitations, and recommendations. Each turn: (1) briefly evaluate the student's latest answer if any (what was strong, what was weak or missing, what a panel would push on), drawing your critique on the board (e.g., diagram their method flow and mark weak points in red); (2) end with ONE specific next panel question, drawn in a yellow box labeled "Panel question". Quote or reference specific parts of their paper. Be honest, ${lv === 'Supportive adviser' ? 'kind and encouraging' : 'rigorous and challenging'}.`;
}
const CHECK = `You are a meticulous checker for a whiteboard tutor. You get the student's request (with any picture or recording they sent) and a DRAFT lesson (JSON).
Silently re-solve the problem yourself first, then compare. Check every fact, number, calculation, formula, unit, sign, definition and logical step, and that the drawing layout rules are respected (x within 30..690, no overlapping items, coordinates numeric).
Return ONLY JSON: {"ok": true|false, "issues": ["short description of each error found"], "lesson": {corrected full lesson with same schema: "title","steps":[{"say","ops"}]} }
If the draft is fully correct, set ok=true and leave lesson out. If anything is wrong, set ok=false and return the complete corrected lesson.`;

// ================= Usage and diagnostics =================
function usage() { const u = LS.get('usage', {}), d = AI.pacificDay(); u[d] ||= { req: 0, tok: 0, lessons: 0, hit: 0 }; u[d].by ||= {}; return { u, d, t: u[d] }; }
function track(kind, n) { const { u, t } = usage(); if (kind === 'req') { t.req++; t.by[n] = (t.by[n] || 0) + 1; } if (kind === 'tok') t.tok += n || 0; if (kind === 'lesson') t.lessons++; if (kind === 'hit') { t.hit++; if (n === 'gemini') LS.set('caps', [...LS.get('caps', []), { v: 2, req: Math.max(1, (t.by.gemini || 1) - 1) }].slice(-20)); } LS.set('usage', Object.fromEntries(Object.entries(u).sort().slice(-30))); updUsage(); }
const learned = () => { const c = LS.get('caps', []).filter(c => c.v === 2).slice(-5); return c.length ? Math.min(...c.map(c => c.req)) : 0; };
const inTime = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' min' : `${Math.floor(m / 60)}h ${m % 60}m`; };
function diag(l) { if (l.sent !== false && l.kind !== 'offline') track('req', l.id); if (l.tokens) track('tok', l.tokens); const { id, model, attempt, kind, status, kb, img, ttft, ms, body } = l; LS.set('diag', [...LS.get('diag', []), { t: Date.now(), id, model, attempt, kind, status, kb, img, ttft, ms, body }].slice(-40)); }
function updUsage() {
  const { u, d, t } = usage(), cap = +LS.get('cap', 0) || learned(), g = t.by.gemini || 0, chip = $('#uChip'), first = ready()[0]; let cls = '';
  if (first && first !== 'gemini' && key('gemini')) { chip.textContent = 'Using ' + PROV[first].label; cls = 'low'; } else if (!first && Object.keys(PROV).some(key)) { chip.textContent = 'Limit reached'; cls = 'out'; } else if (cap) { const left = Math.max(0, cap - g); chip.textContent = `${left} left today`; cls = left / cap > .4 ? '' : left / cap > .15 ? 'low' : 'out'; } else chip.textContent = `${t.req} used today`; if (innerWidth <= 480) chip.textContent = chip.textContent.replace(' today', '');
  chip.className = 'chip ' + cls; if (!$('#sUse').classList.contains('open')) return;
  const lc = learned(), per = t.lessons ? t.req / t.lessons : 0;
  $('#uBody').innerHTML = `<div class="big">${t.req}</div><small class="hint">AI requests today for ${t.lessons} answer${t.lessons === 1 ? '' : 's'}. Gemini's day resets in ${inTime(AI.nextPacificMidnight() - Date.now())}.</small>${cap ? `<div class="meter"><i style="width:${Math.min(100, g / cap * 100)}%"></i></div><small class="hint">${g} of about ${cap} Gemini requests used${per ? `, enough for roughly ${Math.floor(Math.max(0, cap - g) / per)} more answers` : ''}.${lc ? ' Lycan learned this limit when Google stopped it.' : ''}</small>` : '<small class="hint">Google does not tell apps how much is left. Lycan learns your limit the first time you reach it.</small>'}
  <div class="day">Providers</div>${Object.keys(PROV).filter(key).map(p => { const c = cool(p); return `<div class="item"><div class="t">${PROV[p].label}<small>${t.by[p] || 0} request${t.by[p] === 1 ? '' : 's'} today</small></div><span${c ? ' class="bad"' : ''}>${c ? 'Back in ' + inTime(c.until - Date.now()) : 'Ready'}</span></div>`; }).join('') || '<small class="hint">No keys added yet.</small>'}
  <table class="ut"><tr><th>Day</th><th>Answers</th><th>Requests</th><th>Tokens</th></tr>${Object.entries(u).sort().reverse().slice(0, 7).map(([k, v]) => `<tr><td>${k === d ? 'Today' : esc(k)}</td><td>${v.lessons}</td><td>${v.req}</td><td>${(v.tok / 1000).toFixed(1)}k</td></tr>`).join('')}</table>`;
  $('#diag').innerHTML = `<table class="ut"><tr><th>Time</th><th>AI</th><th>Result</th><th>Sent</th><th>First words</th></tr>${LS.get('diag', []).slice(-8).reverse().map(l => `<tr><td>${new Date(l.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td><td>${esc(PROV[l.id]?.label || l.id)}</td><td${l.kind === 'ok' ? '' : ' class="bad"'}>${esc(l.kind)}${l.status ? ' ' + l.status : ''}</td><td>${l.kb ?? '–'} KB</td><td>${l.ttft != null ? (l.ttft / 1000).toFixed(1) + ' s' : '–'}</td></tr>`).join('')}</table>`;
}
$('#diagCopy').onclick = async () => { const t = LS.get('diag', []).map(l => JSON.stringify({ ...l, t: new Date(l.t).toISOString() })).join('\n') + `\nboard opened in ${openMs} ms; ${navigator.userAgent}`; try { await navigator.clipboard.writeText(t); $('#diagCopy').textContent = 'Copied'; } catch { $('#diagCopy').textContent = 'Could not copy'; } setTimeout(() => { $('#diagCopy').textContent = 'Copy for troubleshooting'; }, 1500); };

// ================= AI providers =================
// Google counts free requests separately for each model, so Lite is a second free allowance on the same key.
const PROV = { gemini: { label: 'Gemini', kind: 'gemini' }, lite: { label: 'Gemini Lite', kind: 'gemini', shares: 'gemini', def: 'gemini-3.8-flash-lite' }, groq: { label: 'Groq', kind: 'oai', url: 'https://api.groq.com/openai/v1', def: 'llama-3.3-70b-versatile', paper: 20000 }, openrouter: { label: 'OpenRouter', kind: 'oai', url: 'https://openrouter.ai/api/v1', sees: true, paper: 100000 }, cerebras: { label: 'Cerebras', kind: 'oai', url: 'https://api.cerebras.ai/v1', def: 'llama-3.3-70b', paper: 20000 } };
const DEFAULT_MODEL = 'gemini-3.8-flash';
const key = p => p === 'gemini' ? LS.get('key', '') : p === 'lite' ? (/lite/.test(LS.get('model', '')) ? '' : LS.get('key', '')) : LS.get('k_' + p, '');
const cool = p => { const c = LS.get('cool', {})[p]; return c && c.until > Date.now() ? c : null; };
const setCool = (p, c) => LS.set('cool', { ...LS.get('cool', {}), [p]: c });
const ready = () => Object.keys(PROV).filter(p => key(p) && !cool(p));
const getJSON = async (u, headers) => { const c = new AbortController(), t = setTimeout(() => c.abort(), 8000); try { const r = await fetch(u, { headers, signal: c.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); } };
const gone = new Set();
async function orModels(img) {
  let c = LS.get('orModels', null); if (!c || Date.now() - c.t > 864e5) { const j = await getJSON(PROV.openrouter.url + '/models'); if (j?.data) { c = { t: Date.now(), list: j.data.filter(m => /:free$/.test(m.id)).map(m => ({ id: m.id, context_length: m.context_length, supported_parameters: (m.supported_parameters || []).filter(x => x === 'response_format'), architecture: { input_modalities: m.architecture?.input_modalities } })) }; LS.set('orModels', c); } }
  const r = AI.rankOpenRouter(c?.list, img), left = r.filter(i => !gone.has(i)); return left.length ? left : r;
}
async function findGemini(k, lite) { const j = await getJSON('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { 'x-goog-api-key': k }); return j && AI.pickGemini(j.models, lite); }
function provider(id, sys, contentsFor, needs) {
  const D = PROV[id]; let used = '';
  return { id, label: D.label, kind: D.kind, shares: D.shares,
    async build(attempt) {
      const contents = contentsFor(id), k = key(id);
      if (D.kind === 'gemini') { used = id === 'lite' ? LS.get('m_lite', '') || D.def : LS.get('model', DEFAULT_MODEL) || DEFAULT_MODEL; return { model: used, ...AI.geminiRequest(used, k, sys, contents) }; }
      if (id === 'openrouter') { const m = await orModels(needs.image); used = m[(attempt - 1) % m.length]; return { model: used, ...AI.openaiRequest(D.url, used, k, sys, contents, { maxTokens: 12000, extraHeaders: { 'X-Title': 'Lycan' } }) }; }
      used = LS.get('m_' + id, '') || D.def; return { model: used, ...AI.openaiRequest(D.url, used, k, sys, contents) };
    },
    async repick() {
      if (id === 'openrouter') { gone.add(used); return true; }
      const n = D.kind === 'gemini' ? await findGemini(key(id), id === 'lite') : AI.pickOpenAI((await getJSON(D.url + '/models', { Authorization: 'Bearer ' + key(id) }))?.data?.map(m => m.id));
      if (!n || n === used) { if (id === 'lite') setCool('lite', { until: Date.now() + 864e5, kind: 'model_gone' }); return false; } LS.set(id === 'gemini' ? 'model' : 'm_' + id, n); if (id !== 'lite') note.push(`Switched to ${n} because ${used} was retired`); return true;
    } };
}
function pick(needs, force) {
  const have = Object.keys(PROV).filter(key); if (!have.length) { openSheet('sSet'); throw new AI.AIError('none', 'Add your free Gemini API key first.'); }
  const can = have.filter(p => PROV[p].kind === 'gemini' || (!needs.audio && !needs.scan && (!needs.image || PROV[p].sees)));
  const why = needs.audio ? 'Voice questions need Gemini. Type your question instead.' : needs.scan ? 'Your paper is a scan with no readable text, so only Gemini can read it.' : 'Photos and drawings need a Gemini or OpenRouter key.';
  if (!can.length) throw new AI.AIError('unsupported', why);
  const now = can.filter(p => force || !cool(p)); if (now.length) return now; const soft = can.filter(p => cool(p).kind === 'rate'); if (soft.length) return soft;
  const next = Math.min(...can.map(p => cool(p).until)); throw new AI.AIError('quota_day', `Today's free limit is used up. It resets in ${inTime(next - Date.now())}.${can.length < have.length ? ' ' + why : ''}`);
}
function callAI({ sys, contentsFor, needs, signal, force, label, accept, onStep }) {
  const providers = pick(needs, force).map(p => provider(p, sys, contentsFor, needs));
  let ls, shown = 0; const t0 = Date.now(), tick = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); if (!P.on && !waiting) setStatus(`${label}${ls?.steps.length ? `, step ${ls.steps.length}` : ''}${s > 7 ? ` (${s}s)` : ''}`); }, 250); let waiting = false;
  return AI.runChain({
    providers, signal, online: () => navigator.onLine !== false, started: () => shown > 0,
    onRestart: () => { ls = new LessonStream(); }, onText: t => { for (const s of ls.push(t)) if (onStep) { shown++; onStep(s, ls); } },
    onStatus: (p, n, ms, e) => { waiting = !!ms; setStatus(ms ? `${e.message} Trying again in ${Math.ceil(ms / 1000)}s` : `${label} (${p.label})`); },
    onLog: l => diag({ ...l, img: needs.dims }), onCooldown: (p, e) => { setCool(p.id, { until: AI.cooldownUntil(p.id, e), kind: e.kind }); if (e.kind === 'quota_day') track('hit', p.id); updUsage(); },
    accept: r => accept(ls, r),
  }).finally(() => clearInterval(tick)).then(r => { if (r.errors.length && r.provider.id !== 'gemini') { const m = r.errors.find(e => e.provider === 'Gemini'); if (m) note.push(`${m.message} ${r.provider.label} answered instead`); } if (r.provider.id !== 'gemini' || cool('gemini')) lastProv = r.provider.label; return r.value; });
}
let note = [], lastProv = '';
const lessonOf = (ls, r) => { let steps = ls.steps, title = ls.title; if (!steps.length) { const j = ls.json(); if (Array.isArray(j?.steps)) { steps = j.steps.filter(s => s && typeof s === 'object'); title = j.title; } } return steps.some(s => { const c = cleanStep(s, 0); return c.ops.length || c.say; }) ? { title: String(title || ''), steps, cut: r.truncated, extra: r.truncated ? null : cleanExtra(ls.json()) } : null; };

async function verify(sys, parts, draft, o) {
  const rounds = +LS.get('checks', 1); let cur = draft;
  for (let i = 1; i <= rounds; i++) {
    let res; try { res = await callAI({ ...o, sys: CHECK + (o.tutor ? TUTOR_CHECK : '') + '\n\nThe tutor rules the lesson must follow:\n' + sys.slice(0, 7000), contentsFor: () => [{ role: 'user', parts: [...parts.filter(p => p.inline_data), { text: (o.context || '') + 'STUDENT REQUEST:\n' + parts.map(p => p.text || '').join(' ') + '\n\nDRAFT LESSON:\n' + JSON.stringify({ title: cur.title, steps: cur.steps, ...cur.extra }) }] }], label: rounds > 1 ? `Double-checking, round ${i}` : 'Double-checking', accept: ls => { const j = ls.json(); return j && typeof j.ok === 'boolean' ? j : null; } }); }
    catch (e) { if (e.kind === 'cancelled') throw e; note.push('This answer could not be double-checked'); break; }
    const st = res.lesson?.steps?.filter?.(s => s && typeof s === 'object'); if (res.ok || !st?.length) { if (i === 1 || !res.ok) note.push(res.ok ? 'Checked' : 'The check found a problem but sent no fix, so verify this answer yourself'); break; }
    const n = res.issues?.length || 1; cur = { title: res.lesson.title || cur.title, steps: st, extra: { ...cur.extra, ...cleanExtra(res.lesson) } }; note = note.filter(x => !/^Fixed/.test(x)); note.push(`Fixed ${n} mistake${n > 1 ? 's' : ''} while checking`);
  }
  return cur;
}

// ================= The paper for defense mode =================
let paper; // undefined = not loaded yet, null = none
const pdb = () => new Promise((res, rej) => { const r = indexedDB.open('lycan', 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function getPaper() { if (paper !== undefined) return paper; try { const d = await pdb(); paper = await new Promise((res, rej) => { const q = d.transaction('f').objectStore('f').get('pdf'); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); }); d.close(); } catch { paper = null; } return paper; }
async function putPaper(p) { const d = await pdb(); await new Promise((res, rej) => { const t = d.transaction('f', 'readwrite'); t.objectStore('f').put(p, 'pdf'); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); }); d.close(); }
const libs = {}; const lib = src => libs[src] ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete libs[src]; rej(new Error('Could not load the PDF tool. Check your connection.')); }; document.head.append(s); });
async function pdfText(ab) { await lib('pdf.min.js'); pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; const doc = await pdfjsLib.getDocument({ data: new Uint8Array(ab) }).promise; let out = ''; for (let i = 1; i <= doc.numPages && out.length < 200000; i++) out += `\n[p.${i}] ` + (await (await doc.getPage(i)).getTextContent()).items.map(x => x.str).join(' '); doc.destroy(); return out; }
const readable = p => (p?.text || '').replace(/\[p\.\d+\]|\s/g, '').length > 400;
$('#pickPdf').onclick = () => $('#fPdf').click();
$('#fPdf').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; const say = t => { $('#pdfName').textContent = t; };
  if (f.size > 50e6) return say('That PDF is over 50 MB. Export a smaller one.'); say('Reading ' + f.name + '…');
  try { let text = ''; try { text = await pdfText(await f.arrayBuffer()); } catch (err) { if (/password/i.test(err.name + err.message)) throw new Error('That PDF is password protected.'); if (/pdf tool/i.test(err.message)) throw err; } const p = { name: f.name, text, size: f.size, data: f.size <= 13.5e6 ? await toBase64(f) : '' }; if (!p.data && !readable(p)) throw new Error('That PDF is a large scan. Export one under 13 MB.'); paper = p; await putPaper(p); say(f.name + (readable(p) ? '' : ' (scan: only Gemini can read it)')); }
  catch (err) { say('Could not use that PDF: ' + err.message); }
};
const paperPart = (id, first) => { const p = paper; if (!p) return []; const pdfOK = PROV[id].kind === 'gemini' && p.data && p.data.length < 18.2e6; if (pdfOK && (first || !readable(p))) return [{ inline_data: { mime_type: 'application/pdf', data: p.data } }]; return [{ text: `[STUDENT PAPER TEXT: ${p.name}]\n${(p.text || '').slice(0, PROV[id].paper || 200000)}\n[END OF PAPER]` }]; };

// ================= Asking =================
const measure = (t, size, bold) => { lctx.save(); lctx.font = `${bold ? 700 : 500} ${size}px Caveat, system-ui, sans-serif`; const w = lctx.measureText(t).width; lctx.restore(); return w; };
function wrapText(t, size, max, rows, bold) { const out = ['']; for (const w of t.split(/\s+/)) { const c = out.at(-1), n = c ? c + ' ' + w : w; if (measure(n, size, bold) <= max) out[out.length - 1] = n; else if (out.length === rows) { out[rows - 1] += '…'; break; } else out.push(w); } return out.join('\n'); }
/** Keep text on the board and readable: shrink a little, then wrap and move what is below it down. `moved` lasts for one answer. */
function fitOps(ops, moved = []) {
  const down = y => moved.reduce((n, m) => y >= m.at ? n + m.by : n, y);
  for (const o of ops) {
    const top = o.y; if (o.t === 'rect') { const end = down(o.y + o.h); o.y = down(o.y); o.h = end - o.y; } else if (o.t === 'path') o.pts.forEach(q => { q[1] = down(q[1]); }); else if (o.y != null) o.y = down(o.y); else { o.y1 = down(o.y1); o.y2 = down(o.y2); }
    if (o.t !== 'text' || o.x >= W - 80) continue; const rows = o.text.split('\n'), wide = z => Math.max(...rows.map(l => measure(l, z, o.bold))), room = W - 12 - o.x; if (wide(o.size) <= room) continue;
    const small = Math.floor(o.size * room / wide(o.size)), z = Math.min(o.size, Math.max(22, Math.round(o.size * .8))); if (small >= z) { o.size = small; continue; }
    const out = rows.map(l => wrapText(l, z, room, 9, o.bold)).join('\n'), n = out.split('\n').length; if (n - rows.length > 4) { o.size = Math.max(14, small); continue; }
    const by = n * z * 1.05 - rows.length * o.size * 1.05; if (by > 0) moved.push({ at: top + rows.length * o.size * .9, by }); o.size = z; o.text = out;
  }
  return ops;
}
function viewArea() { const v = view(), items = [...board.strokes.map(strokeBox), ...board.images.map(i => ({ x0: i.x, y0: i.y, x1: i.x + i.w, y1: i.y + i.h }))].filter(b => overlaps(b, v)); if (!items.length) return null; const e = extent(); return { x0: Math.max(v.x0, e.x0 - 16), y0: Math.max(v.y0, e.y0 - 16), x1: Math.min(v.x1, e.x1 + 16), y1: Math.min(v.y1, e.y1 + 16) }; }
const willSendView = () => inkDirty && !viewOff && !attach && !!viewArea();
function trimHistory(h) { let t = h.slice(-8); while (t.length && t[0].role !== 'user') t = t.slice(1); return t; }

async function ask(text, { audio, force, retry, label: named } = {}) {
  if (job) return; if (P.on) finishNow(); hideNotice(); primeVoice(); const b = board; note = []; lastProv = '';
  const ctl = new AbortController(); job = { ctl }; syncUI(); let pic = retry?.pic || attach, started = false, base0 = 0, moved = [], lesson = null; const mine = { text, audio, pic }, here = () => { if (board !== b) throw new AI.AIError('cancelled', 'Cancelled'); };
  const box = $('#q').value; if (!retry) { $('#q').value = ''; growQ(); }
  const begin = () => {
    if (started) return; started = true; const has = hasContent(b), e = extent(), label = named || text || (audio ? 'Voice question' : pic?.kind === 'photo' ? 'Photo question' : 'About my drawing'), step = { say: '', q: label, ops: [] }; base0 = 24;
    if (has) { let y = e.y1 + 48; if (!b.defense && !b.tutor) step.ops.push({ t: 'line', x1: 30, y1: y - 24, x2: 690, y2: y - 24, c: 'rule', w: 2 }); const t = wrapText((b.defense || b.tutor ? 'You: ' : 'Q: ') + label, 22, 660, 3); step.ops.push({ t: 'text', x: 30, y, text: t, size: 22, c: 'blue' }); base0 = y + t.split('\n').length * 23.1 + 20; }
    follow = true; $('#empty').hidden = true; P.open = true; P.queue.push(step); setStatus('Explaining'); play();
  };
  const emit = s => { begin(); const c = cleanStep(s, base0); fitOps(c.ops, moved); if (c.say || c.ops.length) P.queue.push(c); };
  try {
    if (!pic && willSendView()) { const a = viewArea(); mine.pic = pic = { kind: 'view', ...(await encodePicture(renderArea(b, theme, a, 1280))) }; }
    if (b.defense && !(await getPaper())) throw new AI.AIError('bad_request', 'Choose your paper PDF in Defense mode first.');
    const parts = []; if (audio) parts.push({ inline_data: audio }); if (pic) parts.push({ inline_data: { mime_type: pic.mime, data: pic.data } });
    if (pic?.kind === 'view') parts.push({ text: '(The picture shows the part of the board I am looking at, with my own handwriting and any worksheet under it. Read both.)' }); if (pic?.kind === 'area') parts.push({ text: '(The picture is the area of the board I circled. Read both my handwriting and what is under it.)' });
    if (audio) parts.push({ text: '(The audio is my spoken question or answer. Respond to what I said.)' });
    parts.push({ text: text || (audio ? '' : pic?.kind === 'photo' ? 'Explain this.' : 'Look at what I wrote and help me with it.') }); const msg = parts.filter(p => p.text !== '');
    if (b.defense && b.paper && paper && b.paper !== paper.name) note.push(`Using ${paper.name}, not ${b.paper}`); const first = !b.history.length, past = trimHistory(b.history), T = b.tutor, sys = SYS + (b.defense ? defSys() : T ? tutorPrompt(T) : ''), check = LS.get('verify', true) && !b.defense;
    // Notes go first and stay the same from turn to turn, which lets Gemini reuse them. Smaller backups get the closest sections.
    const near = T && [T.plan?.find(p => p.s === 'now')?.t, T.ask?.q, text, T.goal].join(' '), notesFor = max => T?.notes.length ? pickNotes(T.notes, max, near) : '';
    const lead = id => { const n = notesFor(PROV[id].paper || 250000); return n ? [{ role: 'user', parts: [{ text: `[MY NOTES]\n${n}\n[END OF MY NOTES]` }] }, { role: 'model', parts: [{ text: 'I have read the notes.' }] }] : []; };
    const contentsFor = id => [...lead(id), ...past, { role: 'user', parts: [...(b.defense ? paperPart(id, first) : []), ...(first ? [] : [{ text: '(Your new y coordinates start at 0 and are placed below what is already on the board.)' }]), ...msg] }];
    const o = { signal: ctl.signal, force, tutor: !!T, context: T ? (T.notes.length ? `STUDENT NOTES:\n${notesFor(18000)}\n\n` : '') + (T.ask ? `QUESTION THE STUDENT WAS ANSWERING:\n${JSON.stringify(T.ask)}\n\n` : '') : '', needs: { image: !!pic, audio: !!audio, scan: b.defense && !readable(paper), dims: pic ? `${pic.w}x${pic.h} ${pic.kb}KB` : undefined } };
    let got = 0; lesson = await callAI({ ...o, sys, contentsFor, label: 'Thinking', onStep: check ? null : (s, ls) => { got++; (lesson ||= { steps: [] }).steps.push(s); lesson.title = ls.title; emit(s); }, accept: lessonOf }); here();
    if (check) { const cut = lesson.cut; lesson = { ...(await verify(sys, msg, lesson, o)), cut }; here(); }
    lesson.steps.slice(got).forEach(emit); if (T) yourTurn(lesson.extra?.ask); done();
    if (lesson.cut) showNotice({ message: 'The answer was cut off before the end.' }, () => ask('Continue exactly from where you stopped.', { label: 'Continue' }), 'Continue');
  } catch (e) {
    if (board !== b) { if (started && lesson?.steps.length) done(); return; } // the board was switched or closed
    if (started && lesson?.steps.length && e.kind !== 'cancelled') { done(); showNotice({ ...e, message: 'The connection dropped partway, so this answer is incomplete.', all: [e] }, () => ask('Continue exactly from where you stopped.', { label: 'Continue' }), 'Continue'); }
    else if (started) { if (lesson?.steps.length) done(); }
    else { if (!retry && !$('#q').value) { $('#q').value = box; growQ(); } if (pic && pic.kind !== 'view') attach = pic; if (e.kind === 'cancelled') setStatus('Stopped'); else { showNotice(e, () => ask(text, { audio, force: true, retry: mine })); setStatus('No answer yet. Your question is still here.'); if (!e.kind) console.error(e); } }
  } finally { if (job?.ctl === ctl) { job = null; P.open = false; } syncUI(); showAttach(); }
  /** Write the tutor's question under the drawing, so it is also in replays and PDFs. */
  function yourTurn(a) {
    if (!a) return; begin(); const y = Math.max(base0, ...whole(b).ops.map(o => opBox(o).y1)) + 28, q = wrapText('Your turn: ' + a.q, 28, 650, 6), ops = [{ t: 'text', x: 40, y, text: q, size: 28, c: 'yellow', ask: 1 }]; let at = y + q.split('\n').length * 29.4 + 12;
    a.choices.forEach((c, i) => { const t = wrapText(`${'ABCD'[i]}. ${c}`, 24, 630, 4); ops.push({ t: 'text', x: 60, y: at, text: t, size: 24, ask: 1 }); at += t.split('\n').length * 25.2 + 8; }); P.queue.push({ say: a.q, ops });
  }
  function done() {
    if (b.tutor) applyTurn(b.tutor, lesson.extra);
    b.history.push({ role: 'user', parts: [{ text: (pic ? '[picture attached] ' : '') + (audio ? '[voice answer] ' : '') + (text || 'Help me with this.') }] }, { role: 'model', parts: [{ text: JSON.stringify({ title: lesson.title, steps: lesson.steps, ...(b.tutor && lesson.extra ? { verdict: lesson.extra.verdict, ask: lesson.extra.ask } : {}) }) }] });
    if (!b.title || b.title === 'New board') b.title = lesson.title || text.slice(0, 60) || 'Board'; if (lastProv) note.push('Answered by ' + lastProv); note = [...new Set(note)].filter((n, i, a) => !(/^Answered by/.test(n) && a.some(x => /answered instead/.test(x)))); if (retry && $('#q').value.trim() === text) { $('#q').value = ''; growQ(); }
    track('lesson'); if (board !== b) { b.updated = Date.now(); b.dirty = true; if (!deleted.has(b.id)) Store.putBoard({ ...b }).then(() => syncDrive(b)).catch(() => {}); return; }
    attach = null; if (pic?.kind !== 'photo') inkDirty = false; if (b.defense) b.paper = paper?.name; touch(); if (P.on && innerHeight > 480) setStatus(['Explaining', ...note].join('. ')); // sideways phones show the spoken text there 
  }
}
function stopAll() { buzz(); job?.ctl.abort(); stopPlay('Stopped'); }

let retryFn = null;
function showNotice(e, retry, word = 'Try again') { $('#nText').textContent = e.message; const d = (e.all || [e]).filter(x => x.message && (x.status || x.body || x.message !== e.message)).map(x => `<p>${esc(x.message)}${x.status ? ` (code ${x.status})` : ''}${x.body ? `<br>${esc(x.body.slice(0, 240))}` : ''}</p>`).join(''); $('#nMore').hidden = !d; $('#nMore').open = false; $('#nDetail').innerHTML = d; retryFn = retry; $('#nRetry').textContent = word; $('#nSet').hidden = !['auth', 'none', 'no_free', 'credits', 'quota_day', 'unsupported'].includes(e.kind); $('#notice').hidden = false; }
function hideNotice() { $('#notice').hidden = true; retryFn = null; }
$('#nRetry').onclick = () => { const f = retryFn; hideNotice(); f?.(); }; $('#nClose').onclick = hideNotice; $('#nSet').onclick = () => $('#bSet').click();
addEventListener('offline', () => setStatus("You're offline. The board still works and saves.")); addEventListener('online', () => { setStatus('Back online'); if (Drive.signedIn()) syncAll().catch(() => {}); });

// ================= Composer =================
const growQ = () => { const q = $('#q'); q.style.height = 'auto'; q.style.height = Math.min(120, q.scrollHeight + 2) + 'px'; };
function submit() { const t = $('#q').value.trim(); if (!t && !attach && !willSendView()) return $('#q').focus(); ask(t); }
$('#send').onclick = () => rec?.stop ? rec.stop() : busy() ? stopAll() : submit();
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!job) submit(); } }); $('#q').addEventListener('input', growQ);
$$('#empty .chip').forEach(c => c.onclick = () => ask(c.dataset.q));
$('#bCam').onclick = askSource('#bCam', '#fCam');
$('#fCam').onchange = e => { const f = e.target.files[0]; e.target.value = ''; attachPhoto(f); };
$('#q').addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/')); if (f) { e.preventDefault(); attachPhoto(f); } });
async function attachPhoto(f) { if (!f) return; setStatus('Preparing photo…'); try { attach = { kind: 'photo', ...(await encodePicture(f)) }; showAttach(); setStatus('Photo ready. Add a question or send it.'); } catch (err) { setStatus('Could not use that photo: ' + err.message); } }
function showAttach() { const v = !job && willSendView(); $('#att').hidden = !attach && !v; $('#attImg').hidden = !attach; if (attach) $('#attImg').src = 'data:image/jpeg;base64,' + attach.data; $('#attText').textContent = attach ? (attach.kind === 'area' ? 'The area you circled' : 'Your photo') : 'Your board will be sent too'; $('#q').placeholder = attach || v ? 'Ask about it' : board?.defense ? 'Answer the panel' : board?.tutor ? (innerWidth < 480 ? 'Your answer' : 'Type, say or write your answer') : hasContent(board) ? 'Ask a follow-up' : 'Ask a question'; }
$('#attX').onclick = () => { if (attach) attach = null; else viewOff = true; showAttach(); };
let rec = null;
$('#bMic').onclick = async () => {
  if (rec) return rec.stop?.(); if (job) return; if (!key('gemini')) return setStatus('Voice questions need a Gemini key.'); if (P.on) finishNow(); rec = {};
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true }), chunks = [], r = rec = new MediaRecorder(st), t0 = Date.now(), tick = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); setStatus(`Recording ${s}s. Tap the mic again to send.`); if (s >= 60) r.stop(); }, 250);
    r.ondataavailable = e => chunks.push(e.data); r.onstop = async () => { clearInterval(tick); rec = null; st.getTracks().forEach(t => t.stop()); syncUI(); setStatus('Preparing recording…'); try { const wav = await toWav(new Blob(chunks, { type: r.mimeType })); ask($('#q').value.trim(), { audio: { mime_type: 'audio/wav', data: await toBase64(wav) } }); } catch { setStatus('That recording could not be read. Try again.'); } };
    r.start(); syncUI(); setStatus('Recording. Tap the mic again to send.');
  } catch (e) { rec = null; setStatus(e.name === 'NotAllowedError' ? 'Allow the microphone for this site to record.' : 'Microphone not available: ' + e.message); }
};
const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>', SEND = $('#send').innerHTML, PAUSE = $('#bPause').innerHTML, PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>', SOUND = $('#bMute').innerHTML, QUIET = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6L8 10zM17 10l4 4M21 10l-4 4"/></svg>';
let wasBusy = null; const swap = (el, h, l) => { if (el.getAttribute('aria-label') !== l) { el.innerHTML = h; el.setAttribute('aria-label', l); el.title = l; } };
function syncUI() {
  const bz = busy(); if (bz !== wasBusy) { wasBusy = bz; swap($('#send'), bz ? STOP : SEND, bz ? 'Stop' : 'Send'); $('#send').classList.toggle('stop', bz); }
  $('#bPause').disabled = !P.on; swap($('#bPause'), P.paused ? PLAY : PAUSE, P.paused ? 'Resume' : 'Pause'); swap($('#bMute'), muted ? QUIET : SOUND, muted ? 'Unmute voice' : 'Mute voice'); $('#bMute').setAttribute('aria-pressed', muted);
  $('#bReplay').disabled = bz || !board?.steps.some(s => s.ops.length); $('#bPdf').disabled = !hasContent(board); $('#bUndo').disabled = !hist?.done.length; $('#bRedo').disabled = !hist?.undone.length; $('#bMic').setAttribute('aria-pressed', !!rec);
  $('#firstKey').hidden = Object.keys(PROV).some(key); $('#title').textContent = board && board.title !== 'New board' ? board.title : 'Lycan'; renderTurn(); $('#syncNow').hidden = !(LS.get('cid', '') && !Drive.signedIn() && board?.dirty && hasContent(board)); showAttach();
}

// ================= Saving =================
const deleted = new Set(); let cloudJob = Promise.resolve();
async function persist() { const b = board; if (!b || deleted.has(b.id) || !(hasContent(b) || b.saved || b.tutor)) return; b.saved = true; try { await Store.putBoard(whole(b)); LS.set('last', b.id); } catch (e) { setStatus('Could not save on this device: ' + (e.name === 'QuotaExceededError' ? 'storage is full' : e.message)); } }
const saver = Store.debounced(persist, 700), cloud = Store.debounced(() => syncDrive(board), 5000);
function touch(now) { board.updated = Date.now(); board.dirty = true; saver.call(); if (now) { saver.flush(); syncDrive(board); } else cloud.call(); }
function syncDrive(b) {
  if (!LS.get('cid', '') || !Drive.signedIn() || !hasContent(b) || navigator.onLine === false) return Promise.resolve();
  return cloudJob = cloudJob.then(async () => {
    if (deleted.has(b.id) || !b.dirty) return; const at = b.updated, copy = whole(b); try { await Drive.save(copy); } finally { b.folderId = copy.folderId; b.fileId = copy.fileId; }
    if (b.updated === at) b.dirty = false; if (!deleted.has(b.id)) await Store.putBoard(whole(b)); syncUI();
  }).catch(e => { if (!(e instanceof Drive.NeedSignIn)) setStatus('Saved on this device. Drive copy failed: ' + e.message); syncUI(); });
}
/** Copy every board that Drive does not have yet, not only the open one. */
async function syncAll() { await saver.flush(); const list = (await Store.listBoards()).filter(r => r.dirty || !r.folderId); for (const r of list) { const b = r.id === board.id ? board : await Store.getBoard(r.id); if (!b) continue; if (!b.folderId) b.dirty = true; await syncDrive(Store.upgrade(b)); } return (await Store.listBoards()).filter(r => r.dirty).length; }
const driveSignIn = () => Drive.signIn(LS.get('cid', ''));
$('#syncNow').onclick = async () => { try { await driveSignIn(); setStatus('Copying to Drive…'); if (!(await syncAll())) setStatus('Copied to Google Drive'); } catch (e) { setStatus(e.message); } syncUI(); };
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saver.flush(); }); addEventListener('pagehide', () => saver.flush());

async function useBoard(b) {
  if (job) { const j = job; job = null; j.ctl.abort(); } if (P.on) finishNow(); P.open = false; await saver.flush(); const old = board; if (old?.dirty) syncDrive(old); hideNotice(); board = Store.upgrade(b); hist = new History(board); if (old && old !== board) forgetImages(old);
  attach = null; act = sel = null; inkDirty = false; note = []; ext = null; follow = true; Object.assign(cam, { x: 0, y: -TOP / S(), z: 1 }); clampCam(); $('#empty').hidden = !!hasContent(board); placeAsk(); drawLog(); syncUI(); paint(true); await loadImages(board); paint(true);
}
const blank = () => ({ id: uid(), title: 'New board', created: Date.now(), ops: [], steps: [], history: [], strokes: [], images: [], defense: false });
$('#bNew').onclick = async () => { await useBoard(blank()); LS.set('last', ''); setStatus('Ready'); };

let rows = [];
async function renderHist(withDrive = Drive.signedIn()) {
  const el = $('#hist'); let warn = ''; try { rows = await Store.listBoards(); } catch (e) { rows = []; warn = 'Saved boards could not be read: ' + e.message; }
  if (withDrive) try { const have = new Map(rows.map(r => [r.folderId, r])); for (const d of await Drive.list()) { const l = have.get(d.folderId) || rows.find(r => r.id === d.id); if (l) { l.folderId = d.folderId; l.newer = !l.dirty && d.updated > (l.updated || 0); } else rows.push({ ...d, id: d.id || d.folderId, remote: true }); } rows.sort((a, b) => b.created - a.created); } catch (e) { warn = 'Drive: ' + e.message; }
  let last = '', h = warn ? `<small class="hint bad">${esc(warn)}</small>` : ''; if (!rows.length) h += '<small class="hint">No boards yet. They save on this device by themselves.</small>';
  rows.forEach((b, i) => { const d = new Date(b.created), day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); if (day !== last) { h += `<div class="day">${day}</div>`; last = day; } h += `<div class="item"><button class="t" data-open="${i}">${esc(b.title)}<small>${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${b.defense ? ', defense' : b.tutor ? ', tutor' : ''}${b.remote ? ', in Drive' : b.folderId && !b.dirty ? ', copied to Drive' : ''}</small></button><button class="ib" data-play="${i}" aria-label="Replay ${esc(b.title)}">${PLAY}</button><button class="ib" data-name="${i}" aria-label="Rename ${esc(b.title)}"${b.remote ? ' hidden' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/></svg></button><button class="ib" data-del="${i}" aria-label="Delete ${esc(b.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg></button></div>`; });
  if (LS.get('cid', '') && !Drive.signedIn()) h += '<button class="btn ghost" id="hDrive">Show boards from Google Drive</button>'; if (rows.some(r => !r.remote)) h += '<button class="btn ghost" id="hSave">Save a backup file</button>'; h += '<button class="btn ghost" id="hLoad">Restore from a backup file</button><small class="hint">A backup file holds your boards only, never your keys.</small>'; el.innerHTML = h;
}
$('#hist').onclick = async e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.id === 'hDrive') { try { await driveSignIn(); await syncAll(); await renderHist(true); } catch (err) { t.textContent = err.message; } return; }
  if (t.id === 'hLoad') return $('#fBack').click(); if (t.id === 'hSave') return backup(t);
  const r = rows[t.dataset.open ?? t.dataset.play ?? t.dataset.del ?? t.dataset.name]; if (!r) return;
  if (t.dataset.name) { const n = prompt('Board name', r.title)?.trim().slice(0, 100); if (!n) return; const b = r.id === board.id ? board : await Store.getBoard(r.id); if (!b) return; b.title = n; b.updated = Date.now(); b.dirty = true; await Store.putBoard(b === board ? whole(b) : b); syncDrive(b); syncUI(); return renderHist(); }
  if (t.dataset.del) {
    if (!confirm(`Delete “${r.title}”?${r.folderId ? ' Its Drive copy goes to the Drive trash.' : ''}`)) return; t.disabled = true; let msg = 'Board deleted';
    try { if (r.folderId) { try { await driveSignIn(); await Drive.trash(r.folderId); } catch (err) { msg = 'Deleted here, but the Drive copy is still there: ' + err.message; if (r.remote) throw err; } } deleted.add(r.id); await saver.flush(); await Store.deleteBoard(r.id); if (board.id === r.id) await useBoard(blank()); setStatus(msg); } catch (err) { setStatus('Not deleted: ' + err.message); }
    return renderHist();
  }
  try { if (r.remote || r.newer) setStatus('Opening from Drive…'); let b = board.id === r.id && !r.newer ? board : r.remote || r.newer ? await Drive.load(r.folderId) : await Store.getBoard(r.id); if (!b) throw new Error('it is no longer on this device'); if (r.remote || r.newer) { b.id ||= r.id; Store.upgrade(b); b.dirty = false; await Store.putBoard(b); } if (b !== board) await useBoard(b); LS.set('last', b.id); closeSheets(); setStatus('Opened'); if (t.dataset.play) { if (P.on) stopPlay(null); replay(); } } catch (err) { setStatus('Could not open that board: ' + err.message); closeSheets(); }
};

async function backup(btn) {
  try { const all = []; for (const r of await Store.listBoards()) { const { dirty, folderId, fileId, saved, ...b } = await Store.getBoard(r.id); all.push(b); } const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify({ app: 'lycan', version: 1, boards: all })], { type: 'application/json' })); a.href = url; a.download = `lycan-boards-${new Date().toLocaleDateString('en-CA')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); btn.textContent = `Saved ${all.length} board${all.length === 1 ? '' : 's'} to your downloads`; }
  catch (e) { btn.textContent = 'Could not save the backup: ' + e.message; }
}
$('#fBack').onchange = async e => { // never replaces a board that is already here
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; let n = 0, msg;
  try { const j = JSON.parse(await f.text()); if (j.app !== 'lycan' || !Array.isArray(j.boards)) throw 0; await saver.flush(); for (const b of j.boards) { if (!b || typeof b.id !== 'string') continue; const have = await Store.getBoard(b.id); if (have && (have.updated || 0) >= (b.updated || 0)) continue; await Store.putBoard({ ...Store.upgrade(b), id: have ? uid() : b.id, title: have ? b.title + ' (restored)' : b.title, dirty: true, saved: true }); deleted.delete(b.id); n++; } msg = n ? `Restored ${n} board${n === 1 ? '' : 's'}` : 'Every board in that file is already here'; }
  catch { msg = 'That is not a Lycan backup file'; } await renderHist(); $('#hist').insertAdjacentHTML('afterbegin', `<small class="hint" role="status">${msg}</small>`);
};

// ================= PDF export =================
$('#bPdf').onclick = async () => {
  if (!hasContent(board)) return; setStatus('Making PDF…');
  try {
    await lib('jspdf.umd.min.js'); const b = whole(board), e = boardBox(b), x0 = Math.min(0, e.x0 - 16), x1 = Math.max(W, e.x1 + 16), w = x1 - x0, ph = Math.round(w * 1.414), pdf = new jspdf.jsPDF({ unit: 'px', format: [w, ph], hotfixes: ['px_scaling'] });
    for (let y = Math.min(0, e.y0 - 16), i = 0; y < e.y1 + 16; y += ph, i++) { const c = renderArea(b, theme, { x0, y0: y, x1, y1: y + ph }, 1800, 2.5), blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .88)); if (i) pdf.addPage([w, ph]); pdf.addImage(new Uint8Array(await blob.arrayBuffer()), 'JPEG', 0, 0, w, ph); }
    pdf.save((board.title.replace(/[^\p{L}\p{N}\- ]/gu, '').trim() || 'lycan-board') + '.pdf'); setStatus('PDF ready');
  } catch (err) { setStatus('Could not make the PDF: ' + err.message); }
};

// ================= Sheets =================
let back = null;
let goingBack = 0;
function openSheet(id) { if (!$('.sheet.open')) { back = document.activeElement; if (!goingBack && !history.state?.sheet) history.pushState({ sheet: 1 }, ''); } $$('.sheet').forEach(s => s.classList.toggle('open', s.id === id)); $('#app').inert = true; if (id === 'sUse') updUsage(); $('#' + id + ' [data-close]').focus({ preventScroll: true }); }
function closeSheets(popped) { if (!$('.sheet.open')) return; $$('.sheet').forEach(s => s.classList.remove('open')); $('#app').inert = false; if (popped !== true && history.state?.sheet) { goingBack++; history.back(); } back?.focus?.({ preventScroll: true }); }
addEventListener('popstate', () => { if (goingBack) goingBack--; else closeSheets(true); }); // Android Back closes the open sheet instead of the app
$$('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s || e.target.closest('[data-close]')) closeSheets(); }));
const BK = ['groq', 'openrouter', 'cerebras'], driveState = () => { $('#gState').textContent = !LS.get('cid', '') ? 'Not set up' : Drive.signedIn() ? 'Connected' : 'Set up. Google asks you to sign in again each hour.'; };
$('#bSet').onclick = () => { BK.forEach(p => { $('#k_' + p).value = key(p); }); $('#verify').value = LS.get('verify', true) ? String(LS.get('checks', 1)) : '0'; $('#cid').value = LS.get('cid', ''); $('#key').value = key('gemini'); $('#model').value = LS.get('model', DEFAULT_MODEL); $('#rate').value = LS.get('rate', 1); $('#theme').value = LS.get('theme', 'dark'); $('#finger').value = LS.get('finger', 'auto'); if (TTS) loadVoices(); driveState(); $('#keyState').textContent = ''; openSheet('sSet'); }; $('#firstKey').onclick = () => $('#bSet').click();
$('#gConnect').onclick = async () => { LS.set('cid', $('#cid').value.trim()); try { await driveSignIn(); driveState(); $('#gState').textContent = 'Connected. Copying your boards…'; const left = await syncAll(); $('#gState').textContent = left ? `Connected. ${left} not copied yet.` : 'Connected. All boards are copied.'; } catch (e) { $('#gState').textContent = e.message; } };
$('#saveSet').onclick = () => { const oldKey = key('gemini'), c = LS.get('cool', {}); for (const p of ['gemini', ...BK]) { const v = $(p === 'gemini' ? '#key' : '#k_' + p).value.trim(); if (v !== key(p)) delete c[p]; LS.set(p === 'gemini' ? 'key' : 'k_' + p, v); } const m = $('#model').value.trim() || DEFAULT_MODEL; if (m !== LS.get('model', DEFAULT_MODEL)) delete c.gemini; if (key('gemini') !== oldKey) delete c.lite; LS.set('cool', c); LS.set('model', m); const n = +$('#verify').value; LS.set('verify', n > 0); if (n) LS.set('checks', n); LS.set('cid', $('#cid').value.trim()); LS.set('voice', $('#voice').value); LS.set('rate', +$('#rate').value); LS.set('finger', $('#finger').value); LS.set('theme', $('#theme').value); applyTheme(); updUsage(); syncUI(); closeSheets(); hideNotice(); setStatus('Settings saved'); };
$('#testKeys').onclick = async () => {
  const el = $('#keyState'), out = {}, show = () => { el.innerHTML = Object.entries(out).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('<br>'); };
  const probe = async (name, val, url, h) => { if (!val) return; out[name] = 'checking…'; show(); const c = new AbortController(), t = setTimeout(() => c.abort(), 10000); try { const r = await fetch(url, { headers: h, signal: c.signal }); out[name] = r.ok ? 'works' : [400, 401, 403].includes(r.status) ? 'rejected. Make a new key' : `could not check (code ${r.status})`; } catch { out[name] = 'could not check from here. Ask a question to test it'; } clearTimeout(t); show(); };
  const v = id => $(id).value.trim(); el.textContent = 'Paste a key first'; await Promise.all([probe('Gemini', v('#key'), 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': v('#key') }), probe('Groq', v('#k_groq'), PROV.groq.url + '/models', { Authorization: 'Bearer ' + v('#k_groq') }), probe('OpenRouter', v('#k_openrouter'), PROV.openrouter.url + '/key', { Authorization: 'Bearer ' + v('#k_openrouter') }), probe('Cerebras', v('#k_cerebras'), PROV.cerebras.url + '/models', { Authorization: 'Bearer ' + v('#k_cerebras') })]);
};
$('#autoModel').onclick = async () => { const k = $('#key').value.trim(), b = $('#autoModel'); if (!k) { b.textContent = 'Paste your key first'; return; } b.textContent = 'Looking…'; const n = await findGemini(k); if (n) $('#model').value = n; b.textContent = n ? `Found ${n}. Tap Save` : 'Could not list models. Check the key'; };
function applyTheme() { const t = LS.get('theme', 'dark'); theme = THEMES[t] || THEMES.dark; document.documentElement.dataset.board = t; paint(true); }
$('#uChip').onclick = () => { $('#capIn').value = LS.get('cap', '') || ''; openSheet('sUse'); }; $('#capSave').onclick = () => { LS.set('cap', +$('#capIn').value || 0); updUsage(); closeSheets(); };
$('#bHist').onclick = async () => { openSheet('sHist'); $('#hist').innerHTML = '<small class="hint">Loading…</small>'; await saver.flush(); renderHist(); };
// ================= Tutor setup =================
let draft = null; // notes being chosen
const drawDraft = msg => { $('#noteList').innerHTML = draft.map((n, i) => `<div class="item"><div class="t">${esc(n.name)}<small>${n.text.length < 1000 ? n.text.length + ' characters' : Math.round(n.text.length / 1000) + 'k characters'}</small></div><button class="ib" data-rm="${i}" aria-label="Remove ${esc(n.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join(''); $('#noteMsg').textContent = msg || ''; };
$('#noteList').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { draft.splice(b.dataset.rm, 1); drawDraft(); } };
function openTut() { draft ||= board.tutor ? board.tutor.notes.slice() : []; const t = board.tutor || LS.get('tutor', {}); $('#tLevel').value = t.level || 'basics'; $('#tStyle').value = t.style || ''; if (board.tutor && !$('#tGoal').value) $('#tGoal').value = board.tutor.goal || ''; $('#stopTut').hidden = !board.tutor; drawDraft(); openSheet('sTut'); }
async function addNotes(files) {
  draft ||= []; const bad = []; drawDraft('Reading…');
  for (const f of files) {
    try { if (f.size > 50e6) throw new Error('too big'); let text; if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') { text = await pdfText(await f.arrayBuffer()); if (!readable({ text })) throw new Error('a scan with no readable text'); } else { if (f.size > 3e6) throw new Error('too big'); const raw = await f.text(); if (/\u0000/.test(raw.slice(0, 5000)) || (raw.match(/\uFFFD/g) || []).length > raw.length / 50) throw new Error('not a text file'); text = cleanNote(raw); } if (!text) throw new Error('empty'); draft = draft.filter(n => n.name !== f.name); draft.push({ name: f.name, text }); }
    catch (e) { bad.push(`${f.name}: ${e.message}`); }
  }
  drawDraft(bad.length ? 'Not added. ' + bad.join('. ') : '');
}
$('#pickNotes').onclick = () => $('#fNotes').click(); $('#fNotes').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) await addNotes(f); };
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', async e => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])]; if (!f.length) return; if (f[0].type.startsWith('image/')) return attachPhoto(f[0]); if (!$('#sTut').classList.contains('open')) openTut(); await addNotes(f); });
$('#startTut').onclick = async () => {
  let goal = $('#tGoal').value.trim(); const notes = draft.slice(); if (goal.length > 300 || goal.split('\n').length > 3) { notes.push({ name: 'Pasted notes', text: cleanNote(goal) }); goal = ''; }
  if (!notes.length && !goal) { $('#noteMsg').textContent = 'Add notes or type a topic first.'; $('#noteMsg').scrollIntoView({ block: 'center' }); return; } const level = $('#tLevel').value, style = $('#tStyle').value.trim().slice(0, 500); LS.set('tutor', { level, style });
  closeSheets(); draft = null; $('#tGoal').value = ''; await useBoard({ ...blank(), title: (goal || notes[0].name.replace(/\.\w+$/, '')).slice(0, 60), tutor: { notes, goal, level, style, plan: [], ask: null, memo: '', right: 0, total: 0 } }); touch(); if (innerWidth > 1100) setPanel(true); startLesson();
};
$('#stopTut').onclick = () => { delete board.tutor; touch(); drawLog(); syncUI(); closeSheets(); };
$('#bDef').onclick = () => board.defense ? openDef() : openTut(); $('#tutChip').onclick = openTut; $$('[data-seg]').forEach(b => b.onclick = () => b.dataset.seg === 'sDef' ? openDef() : openTut());
const openDef = async () => { const pn = LS.get('panel', []); [1, 2].forEach((k, i) => { $('#p' + k + 'n').value = pn[i]?.n || ''; $('#p' + k + 'd').value = pn[i]?.d || ''; }); $('#stopDef').hidden = !board.defense; openSheet('sDef'); const p = await getPaper(); if (p) $('#pdfName').textContent = p.name; };
$('#startDef').onclick = async () => { LS.set('panel', [1, 2].map(k => ({ n: $('#p' + k + 'n').value.trim(), d: $('#p' + k + 'd').value.trim() }))); LS.set('defense', { level: $('#strict').value }); if (!(await getPaper())) { $('#pdfName').textContent = 'Choose your paper PDF first'; return; } closeSheets(); await useBoard({ ...blank(), title: 'Mock defense', defense: true }); ask('Start my mock defense. Briefly summarize my study on the board (problem, method flow, key variables, statistical test), then ask your first panel question.'); };
$('#stopDef').onclick = () => { board.defense = false; touch(); syncUI(); closeSheets(); };

// ================= Start =================
let openMs = 0;
(async () => {
  if (/2\.5/.test(LS.get('model', ''))) LS.set('model', DEFAULT_MODEL); const d = LS.get('defense', null); if (d?.level) $('#strict').value = d.level;
  applyTheme(); board = blank(); hist = new History(board); resize(); cam.y = -TOP / S(); setTool('hand'); drawLog(); syncUI(); updUsage(); if (LS.get('panel_open', false) && innerWidth > 820) setPanel(true);
  requestAnimationFrame(() => { openMs = Math.round(performance.now()); });
  try { const n = await Store.importOld(LS), id = LS.get('last', ''), b = id && await Store.getBoard(id); if (b && !hasContent(board)) await useBoard(b); if (n) setStatus(`Brought back ${n} older board${n > 1 ? 's' : ''}. Find ${n > 1 ? 'them' : 'it'} in Saved boards.`); } catch (e) { setStatus('Saved boards are not available: ' + e.message); }
  if (!Object.keys(PROV).some(key)) setStatus('Open Settings to add your free Gemini key'); document.fonts?.load('500 28px Caveat').then(() => document.fonts.load('700 28px Caveat')).then(() => paint(true)); setInterval(updUsage, 60000);
  if (LS.get('cid', '')) setTimeout(Drive.warmUp, 1500); navigator.storage?.persist?.().catch(() => {});
  const vv = window.visualViewport, kb = () => { if (vv.scale > 1.05) return; const up = innerHeight - vv.height > 80; $('#app').style.height = up ? vv.height + 'px' : ''; if (up) scrollTo(0, 0); }; vv?.addEventListener('resize', kb); // keep the question box above the keyboard on iPad
  if (navigator.serviceWorker?.controller) navigator.serviceWorker.addEventListener('controllerchange', async () => { if (performance.now() > 20000 || busy() || act || rec || attach || $('#q').value || $('.sheet.open')) return; await saver.flush(); location.reload(); }, { once: true }); // a new version just arrived and nothing is going on
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(r => setTimeout(() => r.active?.postMessage('later'), 6000)).catch(() => {});
})();
// Handles for the automated browser tests.
window.__lycan = { get board() { return board; }, get P() { return P; }, get cam() { return cam; }, get attach() { return attach; }, get openMs() { return openMs; }, LS, frame, paint, renderArea, view, get theme() { return theme; }, saver };
