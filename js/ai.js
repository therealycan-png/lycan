// AI client: error classification, bounded retry, timeouts, cancel, streaming, provider failover.
// No DOM access in this file, so it can be tested in Node.

export class AIError extends Error {
  constructor(kind, message, extra = {}) { super(message); this.name = 'AIError'; this.kind = kind; Object.assign(this, extra); }
}
// Only these are ever retried. Everything else is a problem that a second identical request cannot fix.
export const TRANSIENT = new Set(['rate', 'server', 'network', 'timeout', 'unreadable']);
export const LIMITS = {
  attempts: 3, firstByteMs: 90000, idleMs: 45000, totalMs: 300000, maxRetryWaitMs: 20000,
  bodyBytes: { gemini: 19e6, lite: 19e6, groq: 3.8e6, openrouter: 12e6, cerebras: 3.8e6 },
};

const scrub = s => String(s || '').replace(/AIza[\w-]{10,}|sk-[\w-]{10,}|gsk_\w{10,}|csk-\w{10,}/g, '[key]');

function parseBody(text) {
  try { let j = JSON.parse(text); if (Array.isArray(j)) j = j[0]; return j && j.error ? (typeof j.error === 'string' ? { message: j.error } : j.error) : j || {}; } catch { return {}; }
}

/** How long the provider asked us to wait, in ms (0 when it did not say). */
export function retryAfterMs(headers, err, now = Date.now()) {
  const h = headers?.get?.('retry-after');
  if (h) { const n = Number(h); if (Number.isFinite(n)) return Math.max(0, n * 1000); const d = Date.parse(h); if (d) return Math.max(0, d - now); }
  for (const d of err?.details || []) if (d.retryDelay) return (parseFloat(d.retryDelay) || 0) * 1000;
  const reset = Number(err?.metadata?.headers?.['X-RateLimit-Reset'] || headers?.get?.('x-ratelimit-reset'));
  if (reset > 1e12) return Math.max(0, reset - now);
  return 0;
}

/** Turn an HTTP failure into one specific, actionable error. */
export function classify(label, status, bodyText, headers, now = Date.now()) {
  const err = parseBody(bodyText);
  const msg = scrub(err.message || String(bodyText || '').slice(0, 200) || 'HTTP ' + status);
  const all = msg + ' ' + JSON.stringify(err.details || '') + ' ' + JSON.stringify(err.metadata?.raw || '');
  const x = { status, provider: label, body: scrub(bodyText).slice(0, 400) };
  const mk = (kind, text) => new AIError(kind, text, x);
  if (status === 429) {
    x.retryAfter = retryAfterMs(headers, err, now);
    if (/limit:\s*0\b/i.test(msg)) return mk('no_free', `${label}: this model has no free allowance on your key. Pick a Flash model in Settings.`);
    if (/per[-_ ]?day|daily/i.test(all)) return mk('quota_day', `${label}: today's free limit is used up.`);
    return mk('rate', `${label}: too many requests right now.`);
  }
  if (/api[ _]?key[ _](not valid|invalid|expired)|API_KEY_INVALID|invalid api key/i.test(all) || status === 401)
    return mk('auth', `${label}: your API key was rejected. Paste a new one in Settings.`);
  if (status === 402) return mk('credits', `${label}: this account needs credits for that model.`);
  if (status === 404 || status === 410 || (status === 400 && /no longer available|not a valid model|model.{0,40}(not found|does not exist|decommissioned)/i.test(msg)))
    return mk('model_gone', `${label}: the AI model is no longer available.`);
  if (status === 403) return mk('auth', `${label}: access denied (${msg.slice(0, 140)}).`);
  if (status === 413) return mk('too_large', `${label}: the request was too big. Try a smaller photo, area or PDF.`);
  if (status === 408 || status >= 500) { x.retryAfter = retryAfterMs(headers, err, now); return mk('server', `${label} is overloaded or down right now.`); }
  return mk('bad_request', `${label} refused the request (${status}): ${msg.slice(0, 160)}`);
}

/** Exponential backoff with jitter; a provider's own Retry-After wins. */
export function backoffMs(attempt, retryAfter = 0, random = Math.random) {
  if (retryAfter) return Math.round(retryAfter + random() * 250);
  const cap = Math.min(8000, 1000 * 2 ** (attempt - 1));
  return Math.round(cap / 2 + random() * cap / 2);
}

export function sleep(ms, signal) {
  return new Promise((res, rej) => {
    if (signal?.aborted) return rej(new AIError('cancelled', 'Cancelled'));
    const stop = () => { clearTimeout(t); rej(new AIError('cancelled', 'Cancelled')); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); res(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Server-sent events -> the text of each `data:` message. Safe for any chunk split. */
export async function* sse(body, onByte = () => {}) {
  const rd = body.getReader(), dec = new TextDecoder(); let buf = '', data = [];
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (value) { onByte(); buf += dec.decode(value, { stream: true }); }
      if (done) buf += dec.decode() + '\n\n';
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
        if (line === '') { if (data.length) { yield data.join('\n'); data = []; } }
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (done) return;
    }
  } finally { rd.cancel().catch(() => {}); }
}

// ---- request builders ----
export function geminiRequest(model, key, sys, contents) {
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ system_instruction: { parts: [{ text: sys }] }, contents: contents.map(c => ({ role: c.role, parts: c.parts.map(({ text, inline_data }) => inline_data ? { inline_data } : { text }) })), generationConfig: { responseMimeType: 'application/json', temperature: 0.5 } }),
  };
}
export function openaiRequest(base, model, key, sys, contents, { maxTokens = 6000, extraHeaders = {} } = {}) {
  const messages = [{ role: 'system', content: sys }];
  for (const c of contents) {
    const imgs = c.parts.filter(p => p.inline_data), text = c.parts.filter(p => p.text).map(p => p.text).join('\n');
    if (imgs.some(p => !p.inline_data.mime_type.startsWith('image/'))) throw new AIError('unsupported', 'This AI cannot read that kind of file.');
    messages.push({ role: c.role === 'model' ? 'assistant' : 'user', content: imgs.length ? [{ type: 'text', text }, ...imgs.map(p => ({ type: 'image_url', image_url: { url: `data:${p.inline_data.mime_type};base64,${p.inline_data.data}` } }))] : text });
  }
  messages[0].content += '\nReply with ONLY the JSON object, no other text.';
  return { url: base + '/chat/completions', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, ...extraHeaders }, body: JSON.stringify({ model, messages, temperature: 0.5, max_tokens: maxTokens, stream: true }) };
}

function readGemini(j) {
  const c = j.candidates?.[0];
  return { text: (c?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join(''), finish: c?.finishReason, blocked: j.promptFeedback?.blockReason, tokens: j.usageMetadata?.totalTokenCount };
}
function readOpenAI(j) { const c = j.choices?.[0]; return { text: c?.delta?.content || c?.message?.content || '', finish: c?.finish_reason, tokens: j.usage?.total_tokens }; }

/** One HTTP request, streamed. Resolves {text, truncated, tokens, ttft, status}; throws AIError. */
export async function callOnce({ id, label, kind, req, signal, onText = () => {}, fetchFn = fetch, limits = LIMITS }) {
  const bytes = new Blob([req.body]).size, kb = Math.round(bytes / 1024), t0 = performance.now();
  if (bytes > (limits.bodyBytes[id] || 4e6)) throw new AIError('too_large', `${label}: this request is ${(bytes / 1e6).toFixed(1)} MB, which is over the limit. Try a smaller photo, area or PDF.`, { provider: label, kb, sent: false });
  if (signal?.aborted) throw new AIError('cancelled', 'Cancelled');
  const ctl = new AbortController(); let timedOut = false, idle;
  const onAbort = () => ctl.abort(); signal?.addEventListener('abort', onAbort, { once: true });
  const kill = () => { timedOut = true; ctl.abort(); };
  const total = setTimeout(kill, limits.totalMs); idle = setTimeout(kill, limits.firstByteMs);
  const beat = () => { clearTimeout(idle); idle = setTimeout(kill, limits.idleMs); };
  let status = 0, text = '', finish, blocked, tokens = 0, ttft = null;
  try {
    const r = await fetchFn(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: ctl.signal });
    status = r.status;
    if (!r.ok) throw classify(label, r.status, await r.text(), r.headers);
    const read = kind === 'gemini' ? readGemini : readOpenAI;
    for await (const data of sse(r.body, beat)) {
      if (data === '[DONE]') break;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw classify(label, Number(j.error.code) || 500, data, r.headers);
      const p = read(j); if (p.finish) finish = p.finish; if (p.blocked) blocked = p.blocked; if (p.tokens) tokens = p.tokens;
      if (p.text) { if (ttft == null) ttft = Math.round(performance.now() - t0); text += p.text; onText(p.text); }
    }
    if (!text && (blocked || /SAFETY|RECITATION|PROHIBITED|BLOCKLIST|content_filter/i.test(finish || ''))) throw new AIError('blocked', `${label} declined to answer that. Try rewording it.`, { status });
    if (!text) throw new AIError('unreadable', `${label} sent an empty reply.`, { status });
    // A finished stream always reports a finish reason; without one the connection dropped early.
    return { text, truncated: !finish || /MAX_TOKENS|length/i.test(finish), tokens, ttft, status, kb, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    const meta = { provider: label, status: e.status ?? status, kb, ttft, ms: Math.round(performance.now() - t0) };
    if (e instanceof AIError) throw Object.assign(e, meta);
    if (signal?.aborted) throw new AIError('cancelled', 'Cancelled', meta);
    if (timedOut) throw new AIError('timeout', `${label} took too long to answer.`, meta);
    throw new AIError('network', `Could not reach ${label}. Check your internet connection.`, { ...meta, body: String(e.message).slice(0, 200) });
  } finally { clearTimeout(total); clearTimeout(idle); signal?.removeEventListener('abort', onAbort); }
}

/**
 * Try each provider in order. `providers[i]` = {id,label,kind,build(attempt)->req|Promise, repick?()}.
 * `started()` says whether part of the reply is already on the board: then nothing is re-sent.
 */
export async function runChain({ providers, accept, signal, onText, onRestart = () => {}, started = () => false, onStatus = () => {}, onLog = () => {}, onCooldown = () => {}, online = () => true, fetchFn, random, sleepFn = sleep, limits = LIMITS }) {
  const errors = [];
  for (const p of providers) {
    // Same key and host as an earlier one: skip it when that problem would simply repeat.
    if (p.shares && errors.some(e => e.from === p.shares && ['auth', 'bad_request', 'too_large', 'network'].includes(e.kind))) continue;
    let repicked = false;
    for (let attempt = 1; attempt <= limits.attempts; attempt++) {
      if (signal?.aborted) throw new AIError('cancelled', 'Cancelled');
      if (!online()) throw new AIError('offline', "You're offline. Your board still works and saves; ask again when you're back online.");
      onRestart(); onStatus(p, attempt);
      try {
        const req = await p.build(attempt);
        const r = await callOnce({ ...p, req, signal, onText, fetchFn, limits });
        onLog({ id: p.id, model: req.model, attempt, kind: r.truncated ? 'cut off' : 'ok', ...r, text: undefined });
        const value = accept(r);
        if (value == null) throw new AIError('unreadable', `${p.label} sent a reply Lycan could not read.`, { provider: p.label, logged: true });
        return { value, provider: p, errors, result: r };
      } catch (e0) {
        const e = e0 instanceof AIError ? e0 : new AIError('bad_request', e0.message);
        if (!e.logged) onLog({ id: p.id, attempt, kind: e.kind, status: e.status, kb: e.kb, ttft: e.ttft, ms: e.ms, body: e.body, sent: e.sent });
        if (e.kind === 'cancelled') throw e;
        if (started()) { e.partial = true; throw e; }
        e.provider ||= p.label; e.from = p.id; errors.push(e);
        if (e.kind === 'model_gone' && p.repick && !repicked) { repicked = true; if (await p.repick()) { attempt--; continue; } }
        if (e.kind === 'quota_day' || e.kind === 'no_free') { onCooldown(p, e); break; }
        if (!TRANSIENT.has(e.kind) || attempt === limits.attempts) { if (e.kind === 'rate') onCooldown(p, e); break; }
        if ((e.kind === 'timeout' || e.kind === 'unreadable') && attempt >= 2) break;
        if ((e.retryAfter || 0) > limits.maxRetryWaitMs) { onCooldown(p, e); break; }
        const wait = backoffMs(attempt, e.retryAfter, random); onStatus(p, attempt, wait, e);
        await sleepFn(wait, signal);
      }
    }
  }
  // Lead with the main provider's own problem, and keep one line per provider for the details.
  const last = new Map(errors.map(e => [e.provider, e])); const list = [...last.values()];
  throw Object.assign(new AIError(list[0]?.kind || 'none', list[0]?.message || 'No AI is available.'), { all: list });
}

// ---- cooldown clocks ----
export function pacificDay(now = Date.now()) { return new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
export function nextPacificMidnight(now = Date.now()) {
  const day = pacificDay(now); let lo = now, hi = now + 26 * 3600e3;
  while (hi - lo > 1000) { const mid = (lo + hi) / 2; if (pacificDay(mid) === day) lo = mid; else hi = mid; }
  return Math.ceil(hi);
}
export function cooldownUntil(id, err, now = Date.now()) {
  if (err.kind === 'rate') return now + Math.max(err.retryAfter || 0, 60000);
  if (id === 'gemini' || id === 'lite') return nextPacificMidnight(now);
  if (err.retryAfter) return now + err.retryAfter;
  if (id === 'openrouter') return new Date(now).setUTCHours(24, 0, 0, 0);
  return now + 3600e3;
}

// ---- free model choice ----
const OR_TEXT = ['z-ai/glm-5.3:free', 'google/gemma-4-31b-it:free', 'prime-intellect/intellect-4:free'];
const OR_IMG = ['google/gemma-4-31b-it:free', 'google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-3.5-super-vl:free'];
/** Free OpenRouter models that exist right now, best first. Never returns a paid model. */
export function rankOpenRouter(models, needImage) {
  const pref = needImage ? OR_IMG : OR_TEXT;
  const ok = (models || []).filter(m => /:free$/.test(m.id) && !m.id.startsWith('~') && (m.context_length || 0) >= 32000 && !/toolcall|guard|embed|safety/i.test(m.id)
    && (m.supported_parameters || []).includes('response_format') && (!needImage || (m.architecture?.input_modalities || []).includes('image')));
  const rank = m => { const i = pref.indexOf(m.id); return i < 0 ? 99 : i; };
  const ids = ok.sort((a, b) => rank(a) - rank(b) || (b.context_length || 0) - (a.context_length || 0)).map(m => m.id);
  return ids.length ? ids : pref;
}
export function pickGemini(models, lite = false) {
  const ok = (models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace('models/', ''));
  const ver = n => parseFloat((n.match(/gemini-([\d.]+)/) || [0, 0])[1]);
  const want = lite ? /^gemini-[\d.]+-flash-lite$/ : /^gemini-[\d.]+-flash$/;
  return ok.filter(n => want.test(n)).sort((a, b) => ver(b) - ver(a))[0] || ok.find(n => n === (lite ? 'gemini-flash-lite-latest' : 'gemini-flash-latest')) || null;
}
export function pickOpenAI(ids) {
  const ok = (ids || []).filter(i => !/whisper|tts|guard|embed|orpheus|safeguard/i.test(i));
  for (const re of [/gpt-oss-120b/, /glm/, /llama.*70b/, /qwen/, /gpt-oss/, /llama/]) { const m = ok.find(i => re.test(i)); if (m) return m; }
  return ok[0] || null;
}
