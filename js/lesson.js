// Reads a lesson out of a streamed reply. Only finished steps are ever handed on, so half-received
// text, equations or JSON can never reach the board.

/** Models often put LaTeX inside JSON with single backslashes. Make those parseable. */
export function repairJSON(s) {
  return s
    .replace(/(^|[^\\])\\(?=(?:frac|times|theta|text|tau|tan|beta|bar|binom|boxed|rho|right|nabla|neq)(?![a-z]))/g, '$1\\\\')
    .replace(/\\(?:(["\\/bfnrt]|u[0-9a-fA-F]{4})|)/g, (m, ok) => ok ? m : '\\\\');
}
function parse(s) { const r = repairJSON(s); try { return JSON.parse(r); } catch { try { return JSON.parse(s); } catch { return null; } } }

export class LessonStream {
  constructor() { this.buf = ''; this.steps = []; this.title = ''; this.pos = -1; this.start = -1; this.depth = 0; this.str = false; this.esc = false; this.ended = false; }
  /** Add text; returns the steps that this text completed. */
  push(t) {
    this.buf += t; const out = [];
    if (this.pos < 0) {
      let from = 0; const head = this.buf.trimStart();
      if (head.startsWith('<') && '<think>'.startsWith(head.slice(0, 7))) { const e = this.buf.indexOf('</think>'); if (e < 0) return out; from = e + 8; }
      const m = /"steps"\s*:\s*\[/g; m.lastIndex = from; const hit = m.exec(this.buf); if (!hit) return out;
      const tt = this.buf.slice(from, hit.index).match(/"title"\s*:\s*("(?:[^"\\]|\\.)*")/); if (tt) this.title = parse(tt[1]) || '';
      this.pos = m.lastIndex;
    }
    for (; this.pos < this.buf.length && !this.ended; this.pos++) {
      const c = this.buf[this.pos];
      if (this.str) { if (this.esc) this.esc = false; else if (c === '\\') this.esc = true; else if (c === '"') this.str = false; continue; }
      if (c === '"') this.str = true;
      else if (c === '{' || c === '[') { if (this.depth++ === 0) this.start = this.pos; }
      else if (c === '}' || c === ']') {
        if (this.depth === 0) { this.ended = true; break; }
        if (--this.depth === 0) { const s = parse(this.buf.slice(this.start, this.pos + 1)); if (s && typeof s === 'object' && !Array.isArray(s)) { this.steps.push(s); out.push(s); } }
      }
    }
    return out;
  }
  /** The whole reply as an object, for replies that are not a plain lesson (the checker's). */
  json() { const s = this.buf.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, ''); return parse(s) || parse((s.match(/\{[\s\S]*\}/) || [''])[0]); }
}

const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', omega: 'ω', eta: 'η', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', times: '×', cdot: '·', div: '÷', pm: '±', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', infty: '∞', sum: 'Σ', int: '∫', rightarrow: '→', to: '→', partial: '∂', degree: '°', circ: '°', ldots: '…', dots: '…', quad: '  ' };
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', n: 'ⁿ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };
const conv = (s, map) => [...s].every(c => map[c]) ? [...s].map(c => map[c]).join('') : null;

/** LaTeX or Markdown leftovers -> plain readable math. Unclosed delimiters are fine; it never throws. */
export function mathText(input) {
  let s = String(input ?? ''); if (!/[\\$^_*`]/.test(s)) return s;
  s = s.replace(/\\[()[\]]/g, '').replace(/\$\$/g, '').replace(/\$([^$\n]*[\\^_=+][^$\n]*)\$/g, '$1').replace(/\$(?=[A-Za-z\\])/g, '');
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`+/g, '');
  for (let i = 0; i < 4; i++) s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${/^\w+$/.test(a) ? a : `(${a})`}/${/^\w+$/.test(b) ? b : `(${b})`}`).replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => /^\w+$/.test(a) ? '√' + a : `√(${a})`).replace(/\\(?:text|mathrm|mathbf|boxed|bar|hat|vec)\s*\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\(?:left|right)(?![a-z])/g, '').replace(/\\([A-Za-z]+)/g, (m, w) => GREEK[w] ?? w).replace(/\\[,;:! ]/g, ' ').replace(/\\([%&#_{}$])/g, '$1');
  s = s.replace(/\^\{([^{}]*)\}|\^([\dn+-])/g, (m, a, b) => conv(a ?? b, SUP) ?? `^(${a ?? b})`).replace(/_\{([^{}]*)\}/g, (m, a) => conv(a, SUB) ?? `_${a}`).replace(/([A-Za-zα-ω])_(\d)/g, (m, a, b) => a + SUB[b]);
  return s;
}

const num = v => Number.isFinite(+v) ? +v : null;
/** Clean one drawing op and move it down by `dy`. Returns null when it cannot be drawn. */
export function cleanOp(o, dy = 0) {
  if (!o || typeof o !== 'object') return null; o = { ...o };
  if (o.t === 'rect' && o.w2 == null && +o.w > 12) { o.w2 = o.w; delete o.w; }
  const need = { text: ['x', 'y'], rect: ['x', 'y', 'w2', 'h'], circle: ['x', 'y', 'r'], line: ['x1', 'y1', 'x2', 'y2'], arrow: ['x1', 'y1', 'x2', 'y2'], path: [] }[o.t];
  if (!need) return null;
  for (const k of need) { o[k] = num(o[k]); if (o[k] == null) return null; }
  if (o.t === 'path') { o.pts = (Array.isArray(o.pts) ? o.pts : []).map(p => [num(p?.[0]), num(p?.[1])]).filter(p => p[0] != null && p[1] != null); if (o.pts.length < 2) return null; o.pts.forEach(p => { p[1] += dy; }); }
  if (o.t === 'text') { o.text = mathText(o.text); if (!o.text.trim()) return null; o.size = Math.min(64, Math.max(14, num(o.size) || 28)); }
  if (o.t === 'circle') o.r = Math.abs(o.r); if (o.w != null) o.w = Math.min(12, Math.max(1, num(o.w) || 3));
  if (o.y != null) o.y += dy; if (o.y1 != null) { o.y1 += dy; o.y2 += dy; }
  if (o.c != null) o.c = String(o.c);
  return o;
}
export const cleanStep = (s, dy) => ({ say: mathText(s?.say || ''), ops: (Array.isArray(s?.ops) ? s.ops : []).map(o => cleanOp(o, dy)).filter(Boolean) });
