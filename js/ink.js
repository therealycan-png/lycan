// The student's own marks. Strokes are vectors {id,tool,c,w,pts:[x,y,x,y,...]} in board units.
// Undo keeps small add/remove commands, never bitmaps.
export const UNDO_LIMIT = 200;
const boxes = new WeakMap();
export function strokeBox(s) {
  let b = boxes.get(s); if (b && b.n === s.pts.length) return b;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < s.pts.length; i += 2) { x0 = Math.min(x0, s.pts[i]); x1 = Math.max(x1, s.pts[i]); y0 = Math.min(y0, s.pts[i + 1]); y1 = Math.max(y1, s.pts[i + 1]); }
  const r = s.w / 2; b = { x0: x0 - r, y0: y0 - r, x1: x1 + r, y1: y1 + r, n: s.pts.length }; boxes.set(s, b); return b;
}
export const overlaps = (a, b) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
function near(px, py, ax, ay, bx, by) { const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0; return Math.hypot(px - ax - t * dx, py - ay - t * dy); }
export function hits(s, x, y, r) {
  if (!overlaps(strokeBox(s), { x0: x - r, y0: y - r, x1: x + r, y1: y + r })) return false;
  const p = s.pts, d = r + s.w / 2; if (p.length === 2) return Math.hypot(p[0] - x, p[1] - y) <= d;
  for (let i = 0; i + 3 < p.length; i += 2) if (near(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= d) return true;
  return false;
}
/** Add a point unless it is too close to the last one to matter. */
export function addPoint(s, x, y, min = 0.6) {
  const n = s.pts.length; x = Math.round(x * 10) / 10; y = Math.round(y * 10) / 10;
  if (n && Math.hypot(s.pts[n - 2] - x, s.pts[n - 1] - y) < min) return false; s.pts.push(x, y); return true;
}
export class History {
  constructor(board) { this.board = board; this.done = []; this.undone = []; }
  /** cmd = {add:[{list,item}], del:[{list,item,at}]} where list is 'strokes' or 'images'. */
  push(cmd) { this.done.push(cmd); if (this.done.length > UNDO_LIMIT) this.done.shift(); this.undone.length = 0; }
  add(list, item) { this.board[list].push(item); this.push({ add: [{ list, item }], del: [] }); }
  #out(e) { const l = this.board[e.list], i = l.findIndex(x => x.id === e.item.id); if (i >= 0) l.splice(i, 1); }
  #in(e) { const l = this.board[e.list]; l.splice(Math.min(e.at ?? l.length, l.length), 0, e.item); }
  undo() { const c = this.done.pop(); if (!c) return false; c.add.forEach(e => this.#out(e)); [...c.del].reverse().forEach(e => this.#in(e)); this.undone.push(c); return true; }
  redo() { const c = this.undone.pop(); if (!c) return false; c.del.forEach(e => this.#out(e)); c.add.forEach(e => this.#in(e)); this.done.push(c); return true; }
}
/** Remove strokes under the eraser; records what went where so undo restores the order. */
export function eraseAt(board, x, y, r, into) {
  let n = 0; for (let i = board.strokes.length - 1; i >= 0; i--) if (hits(board.strokes[i], x, y, r)) { into.push({ list: 'strokes', item: board.strokes[i], at: i }); board.strokes.splice(i, 1); n++; } return n;
}
