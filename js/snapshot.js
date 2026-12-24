import { SNAP, fitSize, verifyJPEG } from './snapshot-core.js';
let worker, seq = 0; const waiting = new Map();
function viaWorker(src, o) {
  worker ||= Object.assign(new Worker(new URL('./encode-worker.js', import.meta.url), { type: 'module' }), {
    onmessage: ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); data.error ? w?.rej(new Error(data.error)) : w?.res(data); },
    onerror: () => { for (const w of waiting.values()) w.rej(new Error('worker failed')); waiting.clear(); worker = null; },
  });
  return new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); worker.postMessage({ id, src, ...o }, src instanceof ImageBitmap ? [src] : []); });
}
async function onMain(src, o) { // older Safari: toBlob still encodes asynchronously
  const url = src instanceof Blob ? URL.createObjectURL(src) : null; let img = src;
  if (url) { img = new Image(); img.src = url; try { await img.decode(); } catch { throw new Error('That picture could not be opened'); } finally { URL.revokeObjectURL(url); } }
  const c = document.createElement('canvas'); let edge = o.maxEdge, q = o.quality, blob, w, h;
  for (let i = 0; i < 6; i++) { [w, h] = fitSize(img.naturalWidth || img.width, img.naturalHeight || img.height, edge); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h); blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); if (blob.size <= o.cap) break; if (q > 0.6) q -= 0.1; else edge = Math.round(edge * 0.75); }
  return { blob, w, h };
}
export const toBase64 = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || ''); f.onerror = () => rej(f.error); f.readAsDataURL(blob); });

/** File, Blob or canvas -> checked JPEG {mime, data(base64, no prefix), kb, w, h}. */
export async function encodePicture(src, opts = {}) {
  const o = { ...SNAP, ...opts }; let r;
  if (typeof OffscreenCanvas !== 'undefined' && typeof Worker !== 'undefined') { try { r = await viaWorker(src instanceof Blob ? src : await createImageBitmap(src), o); } catch { /* fall through */ } }
  r ||= await onMain(src, o);
  await verifyJPEG(r.blob, r.w, r.h, o);
  return { mime: 'image/jpeg', data: await toBase64(r.blob), kb: Math.round(r.blob.size / 1024), w: r.w, h: r.h };
}

/** Recording -> 16 kHz mono WAV, a format the AI documents as supported (browsers record webm or mp4). */
export async function toWav(blob) {
  const AC = window.AudioContext || window.webkitAudioContext, ac = new AC(); let buf;
  try { buf = await ac.decodeAudioData(await blob.arrayBuffer()); } finally { ac.close(); }
  const rate = 16000, off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buf.duration * rate)), rate), s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start();
  const pcm = (await off.startRendering()).getChannelData(0), v = new DataView(new ArrayBuffer(44 + pcm.length * 2)), str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  return new Blob([v.buffer], { type: 'audio/wav' });
}
