import test from 'node:test'; import assert from 'node:assert/strict'; import { swText, version } from '../stamp.js';
import { pickGemini } from '../js/ai.js'; import { colour, THEMES } from '../js/board.js'; import { mathText } from '../js/lesson.js';
test('sw.js carries the version of the current files (run `npm run stamp`)', () => assert.equal(swText().match(/VERSION = '(\w+)'/)[1], version()));
test('Lite model choice', () => { const m = ['gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-3.5-flash-lite'].map(n => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })); assert.equal(pickGemini(m, true), 'gemini-3.8-flash-lite'); assert.equal(pickGemini(m), 'gemini-3.8-flash'); });
test('no AI colour can vanish into the board', () => { for (const t of Object.values(THEMES)) for (const c of ['#fff', '#000', 'black', 'bg', 'toString', undefined, 'White']) { const v = colour(c, t); assert.ok(v && v !== t.bg); } });
test('subscripts', () => assert.equal(mathText('x_1 + v_{12}'), 'x₁ + v₁₂'));
