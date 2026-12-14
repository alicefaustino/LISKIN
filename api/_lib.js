// Utilitários compartilhados das funções serverless (arquivo com "_" não vira rota).
import crypto from 'node:crypto';

// ---------- HTTP ----------
export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = extra.retryAfter || null;
  }
}

export function sendJson(res, status, obj, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

export function getIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return String(req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown');
}

export const MAX_BODY = 6 * 1024 * 1024; // ~6 MB

// Lê o corpo JSON (a Vercel já costuma entregar req.body; senão lê o stream).
export async function readJson(req, max = MAX_BODY) {
  const len = Number(req.headers['content-length'] || 0);
  if (len > max) throw new HttpError(413, 'payload_too_large');
  let body;
  try {
    body = req.body;
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
  if (body === undefined || body === null) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > max) throw new HttpError(413, 'payload_too_large');
      chunks.push(c);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (!body.trim()) return {};
    try {
      body = JSON.parse(body);
    } catch {
      throw new HttpError(400, 'invalid_json');
    }
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_json');
  }
  return body;
}

// ---------- Autenticação ----------
// Comparação em tempo constante (compara hashes de tamanho fixo).
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkKey(req) {
  const expected = process.env.LISKIN_ACCESS_KEY;
  if (!expected) throw new HttpError(500, 'server_not_configured');
  return safeEqual(String(req.headers['x-liskin-key'] || ''), expected);
}

export function checkCron(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers['authorization'] || ''));
  return !!m && safeEqual(m[1].trim(), secret);
}

// ---------- Rate limit simples em memória (por instância) ----------
const buckets = new Map();
export function rateLimit(id, max, windowMs, now = Date.now()) {
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  }
  let b = buckets.get(id);
  if (!b || b.reset <= now) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(id, b);
  }
  b.count++;
  return { ok: b.count <= max, retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) };
}
export function _resetRateLimit() { buckets.clear(); }

/**
 * Monta um handler: método, rate limit, autenticação, corpo JSON e tratamento de erros.
 * opts: {methods, rate:[max, janelaMs], auth:'key'|'tick'|'none', body:boolean, name}
 * fn({req,res,body,ip}) devolve o objeto JSON da resposta 200 (ou responde sozinha).
 */
export function route(opts, fn) {
  return async function handler(req, res) {
    try {
      if (!opts.methods.includes(req.method)) {
        res.setHeader('Allow', opts.methods.join(', '));
        throw new HttpError(405, 'method_not_allowed');
      }
      const ip = getIp(req);
      if (opts.rate) {
        const r = rateLimit(`${opts.name}:${ip}`, opts.rate[0], opts.rate[1]);
        if (!r.ok) throw new HttpError(429, 'rate_limited', { retryAfter: r.retryAfter });
      }
      if (opts.auth !== 'none') {
        let ok = opts.auth === 'tick' ? checkCron(req) : false;
        if (!ok) ok = checkKey(req);
        if (!ok) {
          // freia tentativas de adivinhar a chave
          const f = rateLimit(`authfail:${ip}`, 20, 10 * 60 * 1000);
          if (!f.ok) throw new HttpError(429, 'rate_limited', { retryAfter: f.retryAfter });
          throw new HttpError(401, 'unauthorized');
        }
      }
      const body = opts.body && ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readJson(req) : null;
      const out = await fn({ req, res, body, ip });
      if (!res.writableEnded && !res.headersSent) sendJson(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) {
        const h = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
        return sendJson(res, e.status, { error: e.code }, h);
      }
      console.error('erro interno:', e && e.message ? String(e.message).slice(0, 200) : 'desconhecido');
      sendJson(res, 500, { error: 'internal' });
    }
  };
}

// ---------- Gemini ----------
// Modelo padrão: confira na documentação atual quais modelos existem e quais estão na camada gratuita.
export const DEFAULT_MODEL = 'gemini-2.5-flash';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function extractSources(candidate, max = 20) {
  const chunks = candidate?.groundingMetadata?.groundingChunks;
  const out = [];
  const seen = new Set();
  if (!Array.isArray(chunks)) return out;
  for (const c of chunks) {
    const url = c?.web?.uri;
    if (typeof url !== 'string' || !url || seen.has(url)) continue;
    seen.add(url);
    out.push({ title: (typeof c.web.title === 'string' && c.web.title) || url, url });
    if (out.length >= max) break;
  }
  return out;
}

// Modelos de reserva: usados só se o modelo configurado (ou o padrão) for recusado com 404.
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];
let workingModel = null; // lembra o último modelo que respondeu (por instância)

function candidateModels() {
  const out = [];
  const add = (m) => { if (typeof m === 'string' && m.trim() && !out.includes(m.trim())) out.push(m.trim()); };
  add(workingModel);
  add(process.env.GEMINI_MODEL);
  add(DEFAULT_MODEL);
  FALLBACK_MODELS.forEach(add);
  return out;
}

async function geminiOnce({ model, key, payload, timeoutMs }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function callGemini({ contents, tools, generationConfig, systemInstruction, timeoutMs = 26000 }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(500, 'server_not_configured');
  const payload = { contents };
  if (tools) payload.tools = tools;
  if (generationConfig) payload.generationConfig = generationConfig;
  if (systemInstruction) payload.systemInstruction = { parts: [{ text: systemInstruction }] };
  const deadline = Date.now() + timeoutMs;
  const models = candidateModels();
  let r = null;
  let used = null;
  for (const model of models) {
    const left = deadline - Date.now();
    if (left < 2000) break;
    try {
      r = await geminiOnce({ model, key, payload, timeoutMs: left });
    } catch (e) {
      console.error('gemini: falha de rede/timeout', model, e?.name);
      throw new HttpError(504, 'unavailable');
    }
    if (r.status === 404) {
      // Modelo inexistente para esta chave: registra o nome recusado (sem a chave) e tenta o próximo.
      let msg = '';
      try { msg = String((await r.json())?.error?.message || '').slice(0, 200); } catch { /* ignora */ }
      console.error('gemini: modelo nao encontrado', model, msg);
      r = null;
      continue;
    }
    used = model;
    break;
  }
  if (!r) {
    console.error('gemini: nenhum modelo disponível; testados:', models.join(', '));
    throw new HttpError(502, 'model_not_found');
  }
  if (r.status === 429) {
    const ra = parseInt(r.headers.get('retry-after') || '', 10);
    throw new HttpError(429, 'rate_limited', { retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null });
  }
  if (!r.ok) {
    let msg = '';
    try { msg = String((await r.json())?.error?.message || '').slice(0, 200); } catch { /* ignora */ }
    console.error('gemini: status', r.status, used, msg);
    throw new HttpError(502, 'unavailable');
  }
  workingModel = used;
  let data;
  try { data = await r.json(); } catch { throw new HttpError(502, 'unavailable'); }
  const cand = data?.candidates?.[0];
  const text = (cand?.content?.parts || []).map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
  if (!text) {
    const blocked = data?.promptFeedback?.blockReason || cand?.finishReason;
    console.error('gemini: resposta vazia', blocked || '');
    throw new HttpError(502, data?.promptFeedback?.blockReason ? 'blocked' : 'empty_response');
  }
  return { text, sources: extractSources(cand), finishReason: cand?.finishReason || null };
}

// ---------- JSON tolerante ----------
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  try { return JSON.parse(t); } catch { /* segue */ }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) { try { return JSON.parse(fence[1].trim()); } catch { /* segue */ } }
  // varre procurando um objeto {...} balanceado (ciente de strings)
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < t.length; j++) {
      const ch = t[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try { return JSON.parse(t.slice(i, j + 1)); } catch { break; }
      }
    }
  }
  return null;
}

// ---------- Ficha de produto ----------
const STR_FIELDS = ['name', 'brand', 'category', 'desc', 'purpose', 'inci', 'usage', 'freq', 'size', 'price', 'imageUrl', 'versionNote'];
const ARR_FIELDS = ['actives', 'benefits', 'cautions', 'incompat'];
const NOT_COUNTED = new Set(['imageUrl', 'versionNote', 'officialSourceUsed', 'found']);

function normStr(v) {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') return null;
  v = v.trim().slice(0, 4000);
  return v ? v : null;
}
function normArr(v) {
  if (typeof v === 'string') v = v.split(/\n|;/);
  if (!Array.isArray(v)) return null;
  const a = v.map((x) => normStr(x)).filter(Boolean).slice(0, 40);
  return a.length ? a : null;
}

export function normalizeFicha(raw, req = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const f = {};
  for (const k of STR_FIELDS) f[k] = normStr(r[k]);
  for (const k of ARR_FIELDS) f[k] = normArr(r[k]);
  if (f.imageUrl && !/^https?:\/\//i.test(f.imageUrl)) f.imageUrl = null;
  f.name = f.name || req.name || null;
  f.brand = f.brand || req.brand || null;
  f.officialSourceUsed = r.officialSourceUsed === true;
  f.found = r.found === true;
  const notFound = Object.keys(f).filter((k) => !NOT_COUNTED.has(k) && f[k] === null);
  return { ficha: f, notFound };
}

// ---------- Datas/fusos e lembretes ----------
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const fmtCache = new Map();

export function localParts(date, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  return {
    dow: WD[p.weekday], // 0 = segunda
    h: Number(p.hour) % 24,
    m: Number(p.minute),
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

export function isValidTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Devolve {due, date, dow}; "date" é o dia local do horário agendado (usado na deduplicação).
export function dueInfo(now, tz, reminder, windowMin = 6) {
  const no = { due: false, date: null, dow: null };
  try {
    if (!reminder || reminder.on !== true || !Array.isArray(reminder.days)) return no;
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(reminder.time || '');
    if (!m) return no;
    const n = Math.max(1, Math.floor(Number(windowMin)) || 6);
    const nowD = new Date(now);
    if (Number.isNaN(nowD.getTime())) return no;
    const p = localParts(nowD, tz);
    const diff = (p.h * 60 + p.m - (Number(m[1]) * 60 + Number(m[2])) + 1440) % 1440;
    if (diff >= n) return no;
    // instante agendado (pode ser no dia local anterior: virada de dia)
    const sp = localParts(new Date(nowD.getTime() - diff * 60000), tz);
    return { due: reminder.days.includes(sp.dow), date: sp.date, dow: sp.dow };
  } catch {
    return no;
  }
}

export function isDue(now, tz, reminder, windowMin = 6) {
  return dueInfo(now, tz, reminder, windowMin).due;
}

// ---------- Validação de assinatura push ----------
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const B64_RE = /^[A-Za-z0-9_\-+/=]+$/;

export function validateEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try { return new URL(endpoint).protocol === 'https:'; } catch { return false; }
}

export function validateSubscribeBody(b) {
  const err = (m) => ({ ok: false, error: m });
  if (!b || typeof b !== 'object') return err('invalid_body');
  const s = b.subscription;
  if (!s || typeof s !== 'object') return err('invalid_subscription');
  if (!validateEndpoint(s.endpoint)) return err('invalid_endpoint');
  const k = s.keys;
  for (const n of ['p256dh', 'auth']) {
    if (!k || typeof k[n] !== 'string' || !k[n] || k[n].length > 256 || !B64_RE.test(k[n])) return err('invalid_keys');
  }
  if (!isValidTz(b.tz)) return err('invalid_tz');
  if (!b.reminders || typeof b.reminders !== 'object') return err('invalid_reminders');
  const reminders = {};
  for (const per of ['am', 'pm']) {
    const r = b.reminders[per];
    if (r === undefined || r === null) { reminders[per] = { on: false, time: per === 'am' ? '08:00' : '21:00', days: [], msg: '' }; continue; }
    if (typeof r !== 'object' || typeof r.on !== 'boolean') return err(`invalid_${per}`);
    if (typeof r.time !== 'string' || !TIME_RE.test(r.time)) return err(`invalid_${per}_time`);
    if (!Array.isArray(r.days) || r.days.length > 7 || !r.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return err(`invalid_${per}_days`);
    const msg = r.msg === undefined || r.msg === null ? '' : r.msg;
    if (typeof msg !== 'string' || msg.length > 140) return err(`invalid_${per}_msg`);
    reminders[per] = { on: r.on, time: r.time, days: [...new Set(r.days)].sort(), msg: msg.trim() };
  }
  return {
    ok: true,
    value: {
      subscription: { endpoint: s.endpoint, expirationTime: typeof s.expirationTime === 'number' ? s.expirationTime : null, keys: { p256dh: k.p256dh, auth: k.auth } },
      reminders,
      tz: b.tz,
    },
  };
}

export const subKey = (endpoint) => 'liskin:sub:' + crypto.createHash('sha256').update(endpoint).digest('hex');
export const SUBS_SET = 'liskin:subs';

// ---------- Redis / web-push (carregados sob demanda; ganchos para testes) ----------
let _redis = null, _webpush = null;
export function _setDeps({ redis, webpush } = {}) { _redis = redis ?? _redis; _webpush = webpush ?? _webpush; }

export async function getRedis() {
  if (_redis) return _redis;
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) throw new HttpError(500, 'server_not_configured');
  const { Redis } = await import('@upstash/redis');
  _redis = Redis.fromEnv();
  return _redis;
}

export async function getWebPush() {
  if (_webpush) return _webpush;
  const { VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_SUBJECT || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) throw new HttpError(500, 'server_not_configured');
  const mod = await import('web-push');
  const wp = mod.default || mod;
  wp.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  _webpush = wp;
  return wp;
}

// ---------- Execução do "tick" de lembretes ----------
const DEFAULT_BODY = { am: 'Hora da sua rotina da manhã.', pm: 'Hora da sua rotina da noite.' };

export async function runTick({ redis, webpush, now = new Date(), windowMin }) {
  const win = windowMin ?? (parseInt(process.env.TICK_WINDOW_MIN || '', 10) || 6);
  const keys = (await redis.smembers(SUBS_SET)) || [];
  const out = { checked: 0, sent: 0, removed: 0, errors: 0 };
  const remove = async (key) => { await redis.del(key); await redis.srem(SUBS_SET, key); out.removed++; };

  async function one(key) {
    const sub = await redis.get(key);
    if (!sub || !sub.subscription) { await redis.srem(SUBS_SET, key); return; }
    out.checked++;
    for (const period of ['am', 'pm']) {
      const info = dueInfo(now, sub.tz, sub.reminders?.[period], win);
      if (!info.due) continue;
      const sentKey = `liskin:sent:${key.slice('liskin:sub:'.length)}:${period}:${info.date}`;
      const got = await redis.set(sentKey, '1', { nx: true, ex: 2 * 24 * 3600 });
      if (!got) continue; // já enviado hoje
      const msg = sub.reminders[period].msg;
      const payload = JSON.stringify({
        title: 'LISKIN',
        body: msg || DEFAULT_BODY[period],
        url: '/#routine',
        tag: `liskin-${period}`,
      });
      try {
        await webpush.sendNotification(sub.subscription, payload, { TTL: 3600 });
        out.sent++;
      } catch (e) {
        const code = e && e.statusCode;
        if (code === 404 || code === 410) { await remove(key); return; }
        out.errors++;
        console.error('push: falha no envio', code || e?.name);
        await redis.del(sentKey); // libera para nova tentativa dentro da janela
      }
    }
  }

  for (let i = 0; i < keys.length; i += 20) {
    await Promise.all(keys.slice(i, i + 20).map((k) => one(k).catch((e) => { out.errors++; console.error('push: erro', e?.message); })));
  }
  return out;
}
