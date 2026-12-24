export const SNAP = { maxEdge: 1280, quality: 0.8, cap: 1.2e6 };
/** Scale down (never up) so the longest edge is at most `max`. */
export function fitSize(w, h, max = SNAP.maxEdge) { const s = Math.min(1, max / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; }
/** Check what the encoder really produced: some browsers silently hand back PNG. */
export async function verifyJPEG(blob, w, h, { maxEdge, cap } = SNAP) {
  const b = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) throw new Error('Picture was not encoded as JPEG');
  if (Math.max(w, h) > maxEdge) throw new Error('Picture is larger than the limit');
  if (blob.size > cap) throw new Error('Picture is too big to send');
}
