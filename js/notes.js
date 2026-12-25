// The student's notes: split Markdown into sections, pick the parts that matter, and show it safely.
import { mathText } from './lesson.js';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const cleanNote = s => String(s ?? '').replace(/^\uFEFF/, '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim();

/** [{file, heading, path, text}] in order. Text without headings is cut into page-sized pieces. */
export function sections(notes) {
  const out = [];
  for (const n of notes) {
    let trail = [], cur = { file: n.name, heading: '', path: n.name, text: '' }, fence = false; const push = () => { if (cur.text.trim() || cur.heading) out.push(cur); };
    for (const line of n.text.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence; const h = !fence && line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (h) { push(); trail = trail.slice(0, h[1].length - 1); trail[h[1].length - 1] = h[2]; cur = { file: n.name, heading: h[2], path: [n.name, ...trail.filter(Boolean)].join(' > '), text: line + '\n' }; }
      else { if (cur.text.length > 4000 && (!line.trim() || cur.text.length > 6000)) { push(); cur = { ...cur, text: '' }; } cur.text += line + '\n'; }
    }
    push();
  }
  return out;
}
const words = s => new Set((String(s).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map(w => w.replace(/(ing|ies|es|s)$/, '')));

/** Notes for one request. Everything when it fits; otherwise an outline plus the sections closest to `query`. */
export function pickNotes(notes, limit, query = '') {
  const all = notes.map(n => `# FILE: ${n.name}\n${n.text}`).join('\n\n'); if (all.length <= limit) return all;
  const list = sections(notes), q = words(query), tail = '\n\n[Only the most relevant sections are included.]';
  let outline = 'OUTLINE OF ALL NOTES:\n' + list.filter(s => s.heading).map(s => '- ' + s.path).join('\n'); outline = outline.slice(0, Math.floor(limit * .2));
  const df = new Map(), bags = list.map(s => { const b = words(s.text); b.forEach(w => df.set(w, (df.get(w) || 0) + 1)); return b; });
  const score = list.map((s, i) => { const h = words(s.path); let n = 0; for (const w of q) if (bags[i].has(w) || h.has(w)) n += Math.log(1 + list.length / (df.get(w) || 1)) * (h.has(w) ? 3 : 1); return n; });
  let room = limit - outline.length - tail.length - 40; const keep = new Set();
  for (const i of list.map((_, i) => i).sort((a, b) => score[b] - score[a] || a - b)) { const n = list[i].text.length + list[i].path.length + 12; if (n <= room) { keep.add(i); room -= n; } }
  return outline + '\n\n' + list.filter((_, i) => keep.has(i)).map(s => `[${s.path}]\n${s.text}`).join('\n') + tail;
}

function inline(src) {
  const held = [], hold = h => `\u0000${held.push(h) - 1}\u0000`;
  let s = src.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`)).replace(/\$\$([^$]+)\$\$|\\\(([\s\S]+?)\\\)|\$([^$\n]*[\\^_=+][^$\n]*|[A-Za-z])\$/g, (_, a, b, c) => hold(`<i>${esc(mathText(a ?? b ?? c))}</i>`));
  s = esc(s).replace(/!\[([^\]]*)\]\([^)]*\)|!\[\[([^\]]*)\]\]/g, (_, a, b) => `<small>[picture${a || b ? ': ' + (a || b) : ''}]</small>`).replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)[^)]*\)/g, (_, t, u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">`) + t + hold('</a>')).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>').replace(/~~([^~]+)~~/g, '<s>$1</s>').replace(/==([^=]+)==/g, '<mark>$1</mark>').replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?![\w*])/g, '$1<em>$2</em>').replace(/(^|[^\w_])_([^_\s][^_]*)_(?![\w_])/g, '$1<em>$2</em>');
  for (let i = 0; i < 3; i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => held[n]); return s;
}
/** Markdown -> HTML. Everything is escaped first, so notes can never run code. `teach` adds a button to each heading. */
export function renderMarkdown(src, teach = '') {
  const L = String(src).replace(/\u0000/g, '').split('\n'), out = [], item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/, rule = /^\s*([-*_])(\s*\1){2,}\s*$/, bar = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/, cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
  for (let i = 0; i < L.length;) {
    const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if ((m = l.match(/^\s*(```|~~~)/))) { const c = []; for (i++; i < L.length && !L[i].trim().startsWith(m[1]); i++) c.push(L[i]); i++; out.push(`<pre>${esc(c.join('\n'))}</pre>`); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.+?)\s*#*$/))) { const h = inline(m[2]); out.push(`<h4 class="h${m[1].length}"><span>${h}</span>${teach ? `<button data-teach="${esc(m[2])}">${teach}</button>` : ''}</h4>`); i++; continue; }
    if (rule.test(l)) { out.push('<hr>'); i++; continue; }
    if (l.includes('|') && L[i + 1]?.includes('-') && bar.test(L[i + 1])) { const r = []; const head = cells(l); for (i += 2; i < L.length && L[i].includes('|') && L[i].trim(); i++) r.push(cells(L[i])); out.push(`<div class="tw"><table><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr>${r.map(c => `<tr>${c.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</table></div>`); continue; }
    if (/^\s*>/.test(l)) { const c = []; for (; i < L.length && /^\s*>/.test(L[i]); i++) c.push(L[i].replace(/^\s*>\s?/, '').replace(/^\[!(\w+)\][+-]?\s*/, '')); out.push(`<blockquote>${renderMarkdown(c.join('\n'))}</blockquote>`); continue; }
    if (item.test(l)) { const c = []; for (; i < L.length && (item.test(L[i]) || (/^\s{2,}\S/.test(L[i]) && c.length)); i++) { m = L[i].match(item); if (!m) { c[c.length - 1].t += ' ' + L[i].trim(); continue; } c.push({ d: Math.min(4, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), n: /\d/.test(m[2]) ? m[2] : '•', t: m[3] }); } out.push(`<ul>${c.map(x => `<li class="d${x.d}"><b>${esc(x.n)}</b><span>${inline(x.t.replace(/^\[ \]\s/, '☐ ').replace(/^\[[xX]\]\s/, '☑ '))}</span></li>`).join('')}</ul>`); continue; }
    const c = [l.trim()]; for (i++; i < L.length && L[i].trim() && !/^\s*(#{1,6}\s|```|~~~|>)/.test(L[i]) && !item.test(L[i]) && !rule.test(L[i]); i++) c.push(L[i].trim()); out.push(`<p>${inline(c.join(' '))}</p>`);
  }
  return out.join('');
}
