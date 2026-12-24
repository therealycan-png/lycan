// Shrinks and JPEG-encodes pictures away from the main thread.
import { fitSize } from './snapshot-core.js';
self.onmessage = async ({ data: { id, src, maxEdge, quality, cap } }) => {
  try {
    const bmp = src instanceof ImageBitmap ? src : await createImageBitmap(src, { imageOrientation: 'from-image' });
    let edge = maxEdge, q = quality, blob, w, h;
    for (let i = 0; i < 6; i++) {
      [w, h] = fitSize(bmp.width, bmp.height, edge);
      const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(bmp, 0, 0, w, h);
      blob = await c.convertToBlob({ type: 'image/jpeg', quality: q });
      if (blob.size <= cap) break; if (q > 0.6) q -= 0.1; else edge = Math.round(edge * 0.75);
    }
    bmp.close(); self.postMessage({ id, blob, w, h });
  } catch (e) { self.postMessage({ id, error: String(e && e.message || e) }); }
};
