// Gives sw.js a version made from the app files, so installed copies notice every update.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
export const swText = () => readFileSync(new URL('sw.js', import.meta.url), 'utf8');
export function version(sw = swText()) {
  const files = [...sw.match(/const F = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './'), h = createHash('sha256').update(sw.replace(/VERSION = '\w+'/, ''));
  for (const f of files) h.update(f).update(readFileSync(new URL(f, import.meta.url))); return h.digest('hex').slice(0, 10);
}
if (process.argv[1]?.endsWith('stamp.js')) { const sw = swText(), v = version(sw); writeFileSync(new URL('sw.js', import.meta.url), sw.replace(/VERSION = '\w+'/, `VERSION = '${v}'`)); console.log('version', v); }
