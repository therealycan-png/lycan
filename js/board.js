// Drawing: AI ops, pictures and ink onto any 2D context, in board units.
import { strokeBox, overlaps } from './ink.js';
export const W = 720; // width the AI lays out for
export const THEMES = {
  dark: { bg: '#1b1c1e', white: '#f3f1ea', yellow: '#f2c14e', blue: '#7cc4f0', red: '#f08070', green: '#8fd694', pink: '#f5a3c7', orange: '#f5a35c', rule: '#44464a' },
  paper: { bg: '#fbfaf6', white: '#1e2022', yellow: '#946200', blue: '#1b5fa8', red: '#c23a2b', green: '#23733a', pink: '#a83672', orange: '#a8500f', rule: '#cfccc2' },
};
const ALIAS = { black: 'white', purple: 'pink', violet: 'pink', cyan: 'blue', teal: 'green', gold: 'yellow', brown: 'orange', '#2e4d3f': 'rule' };
/** Only theme colours, so nothing the AI picks can vanish into the board. */
export const colour = (c, t) => { const k = String(c || '').toLowerCase(), n = ALIAS[k] || k; return n !== 'bg' && Object.hasOwn(t, n) ? t[n] : t.white; };
const lines = o => (o.text || '').split('\n');
export function opBox(o) {
  const p = 8;
  switch (o.t) {
    case 'text': { const s = o.size || 28, l = lines(o); return { x0: o.x - p, y0: o.y - p, x1: o.x + Math.max(...l.map(t => t.length)) * s * 0.55 + p, y1: o.y + s * 1.05 * l.length + 10 }; }
    case 'rect': return { x0: Math.min(o.x, o.x + o.w2) - p, x1: Math.max(o.x, o.x + o.w2) + p, y0: Math.min(o.y, o.y + o.h) - p, y1: Math.max(o.y, o.y + o.h) + p };
    case 'circle': return { x0: o.x - o.r - p, x1: o.x + o.r + p, y0: o.y - o.r - p, y1: o.y + o.r + p };
    case 'line': case 'arrow': return { x0: Math.min(o.x1, o.x2) - 18, x1: Math.max(o.x1, o.x2) + 18, y0: Math.min(o.y1, o.y2) - 18, y1: Math.max(o.y1, o.y2) + 18 };
    case 'path': { let b = o._b; if (!b) { const xs = o.pts.map(q => q[0]), ys = o.pts.map(q => q[1]); b = { x0: Math.min(...xs) - p, x1: Math.max(...xs) + p, y0: Math.min(...ys) - p, y1: Math.max(...ys) + p }; Object.defineProperty(o, '_b', { value: b }); } return b; }
    default: return { x0: 0, y0: 0, x1: 0, y1: 0 };
  }
}
export const imageBox = i => ({ x0: i.x, y0: i.y, x1: i.x + i.w, y1: i.y + i.h });
export function boardBox(b) {
  let r = null; const add = q => { r = r ? { x0: Math.min(r.x0, q.x0), y0: Math.min(r.y0, q.y0), x1: Math.max(r.x1, q.x1), y1: Math.max(r.y1, q.y1) } : { ...q }; };
  b.ops.forEach(o => add(opBox(o))); b.strokes.forEach(s => add(strokeBox(s))); b.images.forEach(i => add(imageBox(i))); return r;
}
export function drawOp(ctx, o, p, th) {
  ctx.strokeStyle = ctx.fillStyle = colour(o.c, th); ctx.lineWidth = o.w || 3; ctx.lineCap = ctx.lineJoin = 'round';
  switch (o.t) {
    case 'text': {
      const s = o.size || 28, l = lines(o); ctx.font = `${o.bold ? 700 : 500} ${s}px Caveat, system-ui, sans-serif`; ctx.textBaseline = 'top'; let n = Math.floor((o.text || '').length * p), y = o.y;
      for (const t of l) { if (n <= 0) break; ctx.fillText(t.slice(0, n), o.x, y); n -= t.length + 1; y += s * 1.05; }
      if (o.ul && p >= 1) { const w = Math.max(...l.map(t => ctx.measureText(t).width)), u = o.y + s * 1.05 * l.length + 1; ctx.beginPath(); ctx.moveTo(o.x, u); ctx.lineTo(o.x + w, u); ctx.stroke(); } break;
    }
    case 'line': case 'arrow': {
      ctx.beginPath(); ctx.moveTo(o.x1, o.y1); ctx.lineTo(o.x1 + (o.x2 - o.x1) * p, o.y1 + (o.y2 - o.y1) * p);
      if (o.t === 'arrow' && p >= 1) { const a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1); for (const d of [-.4, .4]) { ctx.moveTo(o.x2, o.y2); ctx.lineTo(o.x2 - 16 * Math.cos(a + d), o.y2 - 16 * Math.sin(a + d)); } } ctx.stroke(); break;
    }
    case 'rect': {
      let L = 2 * (Math.abs(o.w2) + Math.abs(o.h)) * p, x = o.x, y = o.y; ctx.beginPath(); ctx.moveTo(x, y);
      for (const [dx, dy] of [[o.w2, 0], [0, o.h], [-o.w2, 0], [0, -o.h]]) { const s = Math.abs(dx + dy) || 1, f = Math.min(1, L / s); x += dx * f; y += dy * f; ctx.lineTo(x, y); L -= s; if (L <= 0) break; } ctx.stroke(); break;
    }
    case 'circle': ctx.beginPath(); ctx.arc(o.x, o.y, o.r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p); ctx.stroke(); break;
    case 'path': { const n = Math.max(1, Math.floor(o.pts.length * p)); ctx.beginPath(); for (let i = 0; i < n; i++) i ? ctx.lineTo(...o.pts[i]) : ctx.moveTo(...o.pts[i]); ctx.stroke(); break; }
  }
}
const paths = new WeakMap();
function strokePath(s) {
  const c = paths.get(s), p = s.pts, n = p.length; if (c && c.n === n) return c.p; const q = new Path2D(); q.moveTo(p[0], p[1]);
  if (n < 6) q.lineTo(p[n - 2] + (n === 2 ? .01 : 0), p[n - 1]); else { for (let i = 2; i + 3 < n; i += 2) q.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2); q.lineTo(p[n - 2], p[n - 1]); }
  paths.set(s, { n, p: q }); return q;
}
export function drawStroke(ctx, s, th) { ctx.save(); ctx.strokeStyle = colour(s.c, th); ctx.lineWidth = s.w; ctx.lineCap = ctx.lineJoin = 'round'; if (s.tool === 'mark') ctx.globalAlpha = .35; ctx.stroke(strokePath(s)); ctx.restore(); }

const pics = new Map();
/** Decode board pictures ahead of drawing. */
export async function loadImages(b) { await Promise.all(b.images.map(async i => { if (pics.has(i.id)) return; const im = new Image(); im.src = 'data:image/jpeg;base64,' + i.data; try { await im.decode(); pics.set(i.id, im); } catch { /* skip a damaged picture */ } })); }
export function forgetImages(b) { b?.images.forEach(i => pics.delete(i.id)); }

/** Draw everything that touches `view` (board units). */
export function drawBoard(ctx, b, th, view) {
  for (const i of b.images) if (overlaps(imageBox(i), view) && pics.has(i.id)) ctx.drawImage(pics.get(i.id), i.x, i.y, i.w, i.h);
  for (const s of b.strokes) if (s.tool === 'mark' && overlaps(strokeBox(s), view)) drawStroke(ctx, s, th);
  for (const o of b.ops) if (overlaps(opBox(o), view)) drawOp(ctx, o, 1, th);
  for (const s of b.strokes) if (s.tool !== 'mark' && overlaps(strokeBox(s), view)) drawStroke(ctx, s, th);
}
/** Board area -> canvas, with the picture or worksheet under the ink included. */
export function renderArea(b, th, area, maxEdge, maxScale = 2) {
  const w = area.x1 - area.x0, h = area.y1 - area.y0, k = Math.min(maxScale, maxEdge / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(w * k)); c.height = Math.max(1, Math.floor(h * k)); const x = c.getContext('2d');
  x.fillStyle = th.bg; x.fillRect(0, 0, c.width, c.height); x.setTransform(k, 0, 0, k, -area.x0 * k, -area.y0 * k); drawBoard(x, b, th, area); return c;
}
